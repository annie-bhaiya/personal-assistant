import { atomic, digest, revision } from "./harness.js";
import { z } from "zod";
import { db, setting, setSetting } from "./store.js";
import { agentRequest } from "./agent-client.js";
import type { AgentMail } from "./mail-context.js";
import type { Domain } from "./agent-types.js";
import { config } from "./config.js";

const embeddingSchema = z.object({
  embeddings: z.array(z.array(z.number()).length(768)),
});
type Chunk = { id: number; date: string; header: string; text: string };
export type RagContext = ReturnType<typeof liveContext> & {
  citations: string[];
};

const queryCache = new Map<string, Buffer[]>();
export async function vectors(
  texts: string[],
  query = false,
  scope = "",
  deadline?: AbortSignal,
) {
  const key = digest([scope, texts, generation()]);
  const cached = query && scope && queryCache.get(key);
  if (cached) return cached;
  if (!texts.length || !config.OLLAMA_SERVICE_KEY) return [];
  try {
    const { embeddings } = embeddingSchema.parse(
      await agentRequest(
        "/embed",
        { texts, query },
        AbortSignal.any([
          AbortSignal.timeout(query ? 5000 : 35000),
          ...(deadline ? [deadline] : []),
        ]),
      ),
    );
    if (
      embeddings.length !== texts.length ||
      embeddings.some(
        (v) =>
          !v.some(Boolean) || v.some((n) => !Number.isFinite(Math.fround(n))),
      )
    )
      return [];
    const result = embeddings.map((entry) =>
      Buffer.from(Float32Array.from(entry).buffer),
    );
    if (query && scope) {
      if (queryCache.size >= 128)
        queryCache.delete(queryCache.keys().next().value!);
      queryCache.set(key, result);
    }
    return result;
  } catch {
    // Lexical retrieval remains available while the optional embedding model starts.
    return [];
  }
}

export const generation = () =>
  (process.env.OLLAMA_EMBED_MODEL || "nomic-embed-text") + ":768:p2";
export function passages(text: string, size = 1800, overlap = 240) {
  const out = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(text.length, start + size);
    if (end < text.length) {
      for (const boundary of ["\n\n", "\n", " "]) {
        const pos = text.lastIndexOf(boundary, end);
        if (pos > start + size * 0.6) {
          end = pos;
          break;
        }
      }
    }
    out.push({ start, end, text: text.slice(start, end) });
    if (end === text.length) break;
    start = end - overlap;
  }
  return out;
}

export function indexLexical(mail: AgentMail) {
  const rev = revision(mail);
  if (
    db
      .prepare("SELECT 1 FROM mail_revisions WHERE message=? AND revision=?")
      .get(mail.id, rev)
  )
    return;
  atomic(() => {
    const header = [mail.subject, mail.sender, mail.receivedAt].join(" | ");
    const put = db.prepare(
      "INSERT INTO email_chunks(chunk_id,message_id,account_email,received_at,contextual_header,chunk_text) VALUES(?,?,?,?,?,?)",
    );
    const next = Math.max(
      Number(setting("chunk_high_water") || 0),
      Number(
        db.prepare("SELECT max(chunk_id) n FROM email_chunks").get()?.n || 0,
      ),
    );
    let id = next;
    db.prepare("DELETE FROM email_chunks WHERE message_id=?").run(mail.id);
    if (!mail.verification) {
      for (const part of [{ id: null, text: mail.body }, ...mail.attachments]) {
        for (const span of passages(part.text, 2000, 220)) {
          put.run(
            ++id,
            mail.id,
            mail.account,
            mail.receivedAt,
            header,
            span.text,
          );
          db.prepare("INSERT INTO chunk_locations VALUES(?,?,?,?,?)").run(
            id,
            rev,
            part.id,
            span.start,
            span.end,
          );
        }
      }
    }
    setSetting("chunk_high_water", String(id));
    db.prepare("INSERT OR REPLACE INTO mail_revisions VALUES(?,?)").run(
      mail.id,
      rev,
    );
  });
}

// The active vec0 tables stay readable until every row of a replacement is ready.
export async function indexEmbeddings(email: string, messageId: string) {
  const model = generation();
  const active = setting("rag_embedding_model");
  const building = !!active && active !== model;
  const batch: { id: number; kind: string; value: string }[] = [];
  for (const [kind, table, col, body, limit] of [
    [
      "email_chunks",
      "c",
      "chunk_id",
      "contextual_header||char(10)||chunk_text",
      10,
    ],
    [
      "review_feedback",
      "f",
      "feedback_id",
      "email_summary||char(10)||coalesce(final_payload_json,'')",
      2,
    ],
  ] as const) {
    const join = building
      ? "LEFT JOIN vector_build v ON v.id=" +
        table +
        "." +
        col +
        " AND v.generation=? AND v.kind=?"
      : "LEFT JOIN " + kind + "_vec v USING(" + col + ")";
    const sql =
      "SELECT " +
      table +
      "." +
      col +
      " id," +
      body +
      " value FROM " +
      kind +
      " " +
      table +
      " " +
      join +
      " WHERE account_email=? AND v." +
      (building ? "id" : col) +
      " IS NULL ORDER BY " +
      (table === "c" ? "message_id=? DESC," : "") +
      col +
      " DESC LIMIT " +
      limit;
    for (const r of db
      .prepare(sql)
      .all(
        ...(building ? [model, kind] : []),
        email,
        ...(table === "c" ? [messageId] : []),
      ))
      batch.push({
        kind,
        id: Number(r.id),
        value: String(r.value).slice(0, 12000),
      });
  }
  const values = await vectors(batch.map((e) => e.value));
  if (model !== generation() || active !== setting("rag_embedding_model"))
    return;
  atomic(() => {
    values.forEach((value, i) => {
      const { id, kind } = batch[i],
        col = kind === "email_chunks" ? "chunk_id" : "feedback_id";
      if (!db.prepare("SELECT 1 FROM " + kind + " WHERE " + col + "=?").get(id))
        return;
      if (building)
        db.prepare("INSERT OR REPLACE INTO vector_build VALUES(?,?,?,?)").run(
          model,
          kind,
          id,
          value,
        );
      else
        db.prepare("INSERT OR IGNORE INTO " + kind + "_vec VALUES(?,?)").run(
          BigInt(id),
          value,
        );
    });
    if (building) {
      const tables = [
        ["email_chunks", "chunk_id"],
        ["review_feedback", "feedback_id"],
      ];
      for (const [kind, col] of tables)
        if (
          db
            .prepare(
              "SELECT 1 FROM " +
                kind +
                " c WHERE NOT EXISTS(SELECT 1 FROM vector_build WHERE generation=? AND kind=? AND id=c." +
                col +
                ") LIMIT 1",
            )
            .get(model, kind)
        )
          return;
      for (const [kind, col] of tables) {
        db.prepare(
          "INSERT OR REPLACE INTO vector_build SELECT ?,?," +
            col +
            ",embedding FROM " +
            kind +
            "_vec",
        ).run(active!, kind);
        db.exec("DELETE FROM " + kind + "_vec");
        db.prepare(
          "INSERT INTO " +
            kind +
            "_vec SELECT id,embedding FROM vector_build JOIN " +
            kind +
            " ON id=" +
            col +
            " WHERE generation=? AND kind=?",
        ).run(model, kind);
      }
      db.prepare("DELETE FROM vector_build WHERE generation<>?").run(active!);
    }
    if (values.length || building) setSetting("rag_embedding_model", model);
  });
}

export function ftsQuery(query: string) {
  return (query.match(/[\p{L}\p{N}_@.-]+/gu) || [])
    .filter((word) => /[\p{L}\p{N}]/u.test(word))
    .slice(0, 15)
    .map((word) => '"' + word + '"')
    .join(" OR ");
}

export async function retrieve(
  mail: AgentMail,
  queries: string[],
  signal?: AbortSignal,
) {
  queries = queries.slice(0, 3);
  const queryVectors =
    setting("rag_embedding_model") === generation()
      ? await vectors(queries, true, digest(["mail", mail.account]), signal)
      : [];
  const rank = new Map<number, { chunk: Chunk; score: number }>();
  const add = (rows: Chunk[]) =>
    rows.forEach((chunk, index) => {
      const days = Math.max(
        0,
        (Date.parse(mail.receivedAt) - Date.parse(chunk.date)) / 86400000,
      );
      rank.set(chunk.id, {
        chunk,
        score:
          (rank.get(chunk.id)?.score || 0) +
          Math.exp(-0.015 * days) / (61 + index),
      });
    });
  const fields =
    "c.chunk_id id,c.message_id message,(SELECT revision FROM chunk_locations WHERE chunk=c.chunk_id) revision,(SELECT json_object('start',start,'end',end,'attachment',attachment) FROM chunk_locations WHERE chunk=c.chunk_id) locator,c.received_at date,c.contextual_header header,c.chunk_text text";
  const lexical = db.prepare(
    "SELECT " +
      fields +
      " FROM email_chunks_fts JOIN email_chunks c ON c.chunk_id=email_chunks_fts.rowid WHERE email_chunks_fts MATCH ? AND c.account_email=? AND c.message_id<>? AND c.received_at<=? AND NOT EXISTS (SELECT 1 FROM mail_sort s WHERE s.message_id=c.message_id AND s.status IN ('pending','trashed','gone')) ORDER BY bm25(email_chunks_fts) LIMIT 15",
  );
  const semantic = db.prepare(
    "SELECT " +
      fields +
      " FROM email_chunks_vec v JOIN email_chunks c ON c.chunk_id=v.chunk_id WHERE c.account_email=? AND c.message_id<>? AND c.received_at<=? AND NOT EXISTS (SELECT 1 FROM mail_sort s WHERE s.message_id=c.message_id AND s.status IN ('pending','trashed','gone')) ORDER BY vec_distance_cosine(v.embedding,?) LIMIT 15",
  );
  queries.forEach((query, i) => {
    const fts = ftsQuery(query);
    if (fts)
      add(lexical.all(fts, mail.account, mail.id, mail.receivedAt) as Chunk[]);
    if (queryVectors[i])
      add(
        semantic.all(
          mail.account,
          mail.id,
          mail.receivedAt,
          queryVectors[i],
        ) as Chunk[],
      );
  });
  return {
    memory: [...rank.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map(({ chunk }) => ({
        ...chunk,
        role: "historical",
        id: "chunk:" + chunk.id,
        text: chunk.text.slice(0, 800),
      })),
    vector: queryVectors[0],
  };
}

export function liveContext(
  mail: AgentMail,
  domain: Domain,
  memory: Awaited<ReturnType<typeof retrieve>>,
) {
  const anchor = Date.parse(mail.receivedAt);
  const mentioned = (mail.body.match(/\b\d{4}-\d{2}-\d{2}\b/g) || [])
    .map(Date.parse)
    .filter(Number.isFinite)
    .slice(0, 5);
  const windows = [anchor, ...mentioned].map((time) => [
    new Date(time - 14 * 86400000).toISOString(),
    new Date(time + 14 * 86400000).toISOString(),
  ]);
  const calendar =
    domain === "calendar" || domain === "reply"
      ? [
          ...new Map(
            windows.flatMap(([from, to]) =>
              db
                .prepare(
                  `SELECT id,title,start,end,source,account,metadata FROM events
      WHERE status='confirmed' AND start<? AND end>? AND (account=? OR account IS NULL)
      ORDER BY start LIMIT 40`,
                )
                .all(to, from, mail.account)
                .map(
                  (row) =>
                    [
                      row.id,
                      {
                        id: String(row.id),
                        title: String(row.title).slice(0, 140),
                        start: String(row.start),
                        end: String(row.end),
                        editable:
                          row.source === "email" &&
                          row.account === mail.account,
                        location: (
                          JSON.parse(String(row.metadata))?.location || ""
                        ).slice(0, 150),
                      },
                    ] as const,
                ),
            ),
          ).values(),
        ].slice(0, 45)
      : [];
  const todos =
    domain === "todo"
      ? db
          .prepare(
            "SELECT todo_id id,title,due_at,project_tag FROM todos WHERE account_email=? AND status='open' ORDER BY due_at LIMIT 25",
          )
          .all(mail.account)
      : [];
  const thread = db
    .prepare(
      `SELECT id, subject, substr(current_turn_text,1,600) body FROM email_messages
      WHERE account_email=? AND thread_id=(SELECT thread_id FROM email_messages WHERE id=?)
        AND subject<>'Verification notice' AND NOT EXISTS (SELECT 1 FROM mail_sort s WHERE s.message_id=email_messages.id AND s.status IN ('pending','trashed','gone')) AND id<>? AND received_at<=? ORDER BY received_at DESC LIMIT 5`,
    )
    .all(mail.account, mail.id, mail.id, mail.receivedAt);
  const haystack = [mail.sender, mail.subject, mail.body]
    .join(" ")
    .toLowerCase();
  const entities = db
    .prepare(
      "SELECT entity_id id,aliases_json,summary FROM entities WHERE account_email=?",
    )
    .all(mail.account)
    .filter((row) =>
      (JSON.parse(String(row.aliases_json)) as string[]).some((alias) =>
        haystack.includes(alias.toLowerCase()),
      ),
    )
    .map(({ id, summary }) => ({ id, summary }));
  const feedback = ["accepted", "dismissed"].flatMap((group) => {
    const distance = memory.vector
      ? "CASE WHEN v.embedding IS NULL THEN 2.0 ELSE vec_distance_cosine(v.embedding,?) END,"
      : "";
    const accepted =
      group === "accepted" ? "IN ('approved','edited')" : "='dismissed'";
    const args = memory.vector
      ? [mail.account, domain, memory.vector]
      : [mail.account, domain];
    return db
      .prepare(
        `SELECT 'feedback:' || f.feedback_id id,f.decision,
      substr(f.email_summary,1,500) email_summary,substr(f.final_payload_json,1,700) final_payload_json
      FROM review_feedback f LEFT JOIN review_feedback_vec v ON v.feedback_id=f.feedback_id
      WHERE f.account_email=? AND f.domain=? AND f.decision ${accepted}
      ORDER BY ${distance} f.feedback_id DESC LIMIT 2`,
      )
      .all(...args);
  });
  const citations = [
    ...memory.memory,
    ...thread,
    ...calendar,
    ...todos,
    ...entities,
    ...feedback,
  ].map((item) => String(item.id));
  return {
    current: { role: "current", id: mail.id, revision: revision(mail) },
    calendar: calendar.map((t) => ({
      ...t,
      role: "target",
      revision: digest(t),
    })),
    todos: todos.map((t) => ({
      ...t,
      id: String(t.id),
      role: "target",
      revision: digest(t),
    })),
    thread,
    entities,
    feedback: feedback.map((t) => ({
      ...t,
      role: "feedback",
      revision: digest(t),
    })),
    memory: memory.memory,
    citations,
    replyTo: mail.replyTo,
  };
}
