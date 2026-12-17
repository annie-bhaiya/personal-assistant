import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { join, resolve, sep, basename, extname } from "node:path";
import { db } from "./store.js";
import { config } from "./config.js";
import { atomic, digest } from "./harness.js";
import { mappedPaths, ProposalError } from "./policy.js";
import { ftsQuery, generation, passages, vectors } from "./rag.js";
import { hasVerificationSecret } from "./mail-triage.js";
import type { Args } from "./chat-reads.js";

export const collections = () =>
  mappedPaths(process.env.CHAT_DOCUMENT_ROOTS || "");
const parser = "text-1";
const blocked = [
  resolve("data"),
  resolve("tokens"),
  resolve("config"),
  resolve(config.DATABASE_PATH),
];
async function inspect(collection: string, path: string) {
  const root = collections()[collection];
  if (
    !root ||
    !Object.hasOwn(collections(), collection) ||
    /(^|[\\/])(\.|tokens?\b|credentials?\b|secrets?\b|verification\b|node_modules\b)/i.test(
      path,
    )
  )
    throw Error("Excluded");
  const file = resolve(root, path);
  if (
    !file.startsWith(resolve(root) + sep) ||
    blocked.some((b) => file === b || file.startsWith(b + sep)) ||
    (await realpath(file)) !== file
  )
    throw Error("Excluded");
  const info = await stat(file);
  if (!info.isFile() || info.size > 8 * 1024 * 1024) throw Error("Unavailable");
  const bytes = await readFile(file);
  return {
    revision: digest(bytes.toString("base64")),
    modified: info.mtimeMs,
    bytes,
  };
}
async function parse(path: string, bytes: Buffer) {
  const parts: { page?: number; heading?: string; text: string }[] = [];
  if (extname(path).toLowerCase() === ".pdf") {
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = getDocument({
      data: new Uint8Array(bytes),
      useSystemFonts: true,
      verbosity: 0,
    });
    const pdf = await task.promise;
    try {
      if (pdf.numPages > 300) throw Error("Too many pages");
      for (let page = 1; page <= pdf.numPages; page++) {
        const content = await (await pdf.getPage(page)).getTextContent();
        parts.push({
          page,
          text: content.items
            .map((t) => ("str" in t ? t.str + (t.hasEOL ? "\n" : " ") : ""))
            .join("")
            .trim(),
        });
      }
    } finally {
      await task.destroy();
    }
  } else
    for (const section of bytes.toString("utf8").split(/(?=^#{1,6} )/m))
      parts.push({
        heading: section.match(/^#+ (.+)/)?.[1]?.slice(0, 160),
        text: section,
      });
  if (
    parts.some(
      (p) =>
        hasVerificationSecret("", p.text) ||
        /\b(?:access_token|refresh_token|private key|password\s*[:=])\b/i.test(
          p.text,
        ),
    )
  )
    throw Error("Protected");
  return parts
    .flatMap(({ text, ...meta }) =>
      passages(text).map((s) => ({
        body: s.text,
        locator: {
          ...meta,
          start: s.start,
          end: s.end,
          paragraph: text.slice(0, s.start).split(/\n\s*\n/).length,
          through: text.slice(0, s.end).split(/\n\s*\n/).length,
        },
      })),
    )
    .filter((r) => r.body.trim());
}
const remove = (id: string) =>
  db.prepare("DELETE FROM documents WHERE id=?").run(id);
async function permitted(row: Args) {
  try {
    if ((await inspect(row.collection, row.path)).revision === row.revision)
      return true;
  } catch {}
  db.prepare("DELETE FROM documents WHERE id=? AND revision=?").run(
    row.id,
    row.revision,
  );
  return false;
}
export async function indexDocuments(limit = 6) {
  const seen = new Set<string>();
  const visit = async (
    collection: string,
    root: string,
    dir: string,
  ): Promise<void> => {
    const entries = await readdir(join(root, dir), {
      withFileTypes: true,
    }).catch(() => []);
    for (const entry of entries) {
      if (
        entry.isSymbolicLink() ||
        entry.name.startsWith(".") ||
        entry.name === "node_modules"
      )
        continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        await visit(collection, root, path);
        continue;
      }
      const id = digest([collection, path]);
      let input;
      try {
        input = await inspect(collection, path);
      } catch {
        continue;
      }
      seen.add(id);
      if (
        db
          .prepare(
            "SELECT 1 FROM documents WHERE id=? AND revision=? AND parser=?",
          )
          .get(id, input.revision, parser)
      )
        continue;
      remove(id);
      if (limit-- <= 0) continue;
      let status = "unsupported",
        chunks: Awaited<ReturnType<typeof parse>> = [];
      if (/\.(txt|md|pdf)$/i.test(path)) {
        try {
          chunks = await parse(path, input.bytes);
          status = chunks.length ? "ready" : "no_text";
        } catch {
          status = "unavailable";
        }
      }
      atomic(() => {
        db.prepare("INSERT INTO documents VALUES(?,?,?,?,?,?,?)").run(
          id,
          collection,
          path,
          input.revision,
          input.modified,
          status,
          parser,
        );
        const put = db.prepare(
          "INSERT INTO passages(doc,revision,locator,body) VALUES(?,?,?,?)",
        );
        for (const c of chunks)
          put.run(id, input.revision, JSON.stringify(c.locator), c.body);
      });
    }
  };
  for (const [name, root] of Object.entries(collections()))
    await visit(name, root, "");
  for (const r of db.prepare("SELECT id FROM documents").all())
    if (!seen.has(String(r.id))) remove(String(r.id));
  const model = generation();
  const rows = db
    .prepare(
      "SELECT p.id,p.body FROM passages p LEFT JOIN passage_generation g USING(id) WHERE g.model IS NULL OR g.model<>? LIMIT 10",
    )
    .all(model);
  const batch = await vectors(rows.map((r) => String(r.body)));
  atomic(() =>
    batch.forEach((vec, i) => {
      const id = BigInt(Number(rows[i].id));
      if (!db.prepare("SELECT 1 FROM passages WHERE id=?").get(id)) return;
      db.prepare("DELETE FROM passage_vec WHERE id=?").run(id);
      db.prepare("INSERT INTO passage_vec VALUES(?,?)").run(id, vec);
      db.prepare("INSERT OR REPLACE INTO passage_generation VALUES(?,?)").run(
        id,
        model,
      );
    }),
  );
  return limit < 0;
}
export async function authorizedPassage(id: string) {
  const row = db
    .prepare(
      "SELECT d.*,p.body,p.locator,p.id pid FROM documents d JOIN passages p ON d.id=p.doc WHERE p.id=? AND p.revision=?",
    )
    .get(...id.split(":").slice(1, 3));
  if (!row || !(await permitted(row)))
    throw new ProposalError("Source unavailable or changed");
  return {
    id,
    kind: "document",
    title: basename(String(row.path)),
    excerpt: String(row.body),
    observedAt: new Date(Number(row.modified)).toISOString(),
    locator: {
      documentId: row.id,
      revision: row.revision,
      ...JSON.parse(String(row.locator)),
    },
  };
}
export async function documentEvidence(a: Args, signal?: AbortSignal) {
  const scope = Object.keys(collections()).filter(
    (k) => !a.collectionIds || a.collectionIds.includes(k),
  );
  const limitations: string[] = [];
  const docs = [];
  for (const r of db.prepare("SELECT * FROM documents").all()) {
    if (
      !scope.includes(String(r.collection)) ||
      (a.documentIds && !a.documentIds.includes(r.id))
    )
      continue;
    if (!(await permitted(r)) || r.status !== "ready") {
      limitations.push("A source was removed, changed or could not be read.");
      continue;
    }
    docs.push(r.id);
  }
  if (!scope.length || !docs.length)
    limitations.push("No authorized indexed documents in scope.");
  const ids = JSON.stringify(docs);
  const query = ftsQuery(a.query);
  const lexical = query
    ? db
        .prepare(
          "SELECT p.id,p.revision FROM passage_fts JOIN passages p ON p.id=passage_fts.rowid WHERE passage_fts MATCH ? AND p.doc IN (SELECT value FROM json_each(?)) ORDER BY bm25(passage_fts) LIMIT 20",
        )
        .all(query, ids)
    : [];
  const [v] = await vectors(
    [a.query],
    true,
    digest(["documents", scope, docs]),
    signal,
  );
  const semantic = v
    ? db
        .prepare(
          "SELECT p.id,p.revision FROM passage_vec v JOIN passages p ON p.id=v.id JOIN passage_generation g ON g.id=p.id WHERE g.model=? AND p.doc IN (SELECT value FROM json_each(?)) ORDER BY vec_distance_cosine(embedding,?) LIMIT 20",
        )
        .all(generation(), ids, v)
    : [];
  const scores = new Map<string, number>();
  for (const list of [lexical, semantic])
    list.forEach((r, i) => {
      const id = "doc:" + r.id + ":" + r.revision;
      scores.set(id, (scores.get(id) || 0) + 1 / (61 + i));
    });
  const citations: Awaited<ReturnType<typeof authorizedPassage>>[] = [];
  for (const [id] of [...scores].sort((x, y) => y[1] - x[1])) {
    const c = await authorizedPassage(id);
    if (!citations.some((t) => t.excerpt === c.excerpt)) citations.push(c);
    if (citations.length === 8) break;
  }
  return {
    citations,
    scope,
    examined: docs.length,
    limitations,
    mode: semantic.length ? "hybrid" : "lexical",
  };
}
