import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { simpleParser } from "mailparser";
const root = mkdtempSync(join(tmpdir(), "pa-eval-"));
const docs = join(root, "docs");
mkdirSync(docs);
writeFileSync(join(root, "profile.json"), "{}");
const accounts = ["google@example.org", "outlook@example.org"];
Object.assign(process.env, {
  DOTENV_CONFIG_PATH: join(root, ".env"),
  PERSONAL_CONTEXT_PATH: join(root, "profile.json"),
  DATABASE_PATH: join(root, "eval.sqlite"),
  TOKEN_ENCRYPTION_KEY: "ac".repeat(32),
  GOOGLE_ACCOUNTS: accounts[0],
  MICROSOFT_ACCOUNTS: accounts[1],
  GOOGLE_TARGET_ACCOUNT: accounts[0],
  OLLAMA_SERVICE_KEY: "a".repeat(32),
  CHAT_DOCUMENT_ROOTS: JSON.stringify({ docs }),
  OLLAMA_EMBED_MODEL: "fixture-1",
});
const { db, setting } = await import("../src/store.js");
const { persistMail } = await import("../src/mail-context.js");
const { indexLexical, indexEmbeddings, retrieve, ftsQuery, generation } =
  await import("../src/rag.js");
const { documentEvidence, indexDocuments } =
  await import("../src/documents.js");

test("synthetic retrieval gate across provider, thread and document families", async (t) => {
  t.after(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  let calls = 0,
    lexical = true;
  // Deterministic hashed bag of words exercises the vector path without claiming
  // to measure an installed embedding model.
  t.mock.method(globalThis, "fetch", async (_, init) => {
    if (lexical) throw Error("no embedding service");
    calls++;
    const { texts } = JSON.parse(init.body);
    return Response.json({
      embeddings: texts.map((text: string) => {
        const vector = Array(768).fill(0);
        for (const w of text.toLowerCase().match(/[a-z0-9]+/g) || []) {
          const hash = [...w].reduce(
            (h, c) => (31 * h + c.charCodeAt(0)) % 768,
            0,
          );
          vector[hash]++;
        }
        return vector;
      }),
    });
  });
  const topics = [
    "registration",
    "boarding",
    "visa",
    "tuition",
    "internship",
    "grant",
    "seminar",
    "travel",
    "housing",
    "workshop",
  ];
  const fixtures = [];
  for (let i = 0; i < 60; i++) {
    const account = accounts[i % 2],
      topic = topics[i % topics.length],
      code = "PA" + (7300 + i);
    const body =
      "Corrected " +
      topic +
      " deadline for " +
      code +
      " is July " +
      ((i % 28) + 1) +
      ".";
    const source = await simpleParser(
      "From: Maya <maya@example.com>\r\nSubject: " +
        topic +
        "\r\n\r\n" +
        body +
        "\r\n> An old date for PA9000.",
    );
    for (const email of accounts) {
      const m = persistMail(email, code, source, new Date("2026-01-01"));
      indexLexical(m);
      if (email === account)
        fixtures.push({
          account,
          id: m.id,
          code,
          query: [
            code + " deadline",
            topic + " " + code,
            code + " corrected date",
          ][i % 3],
          split: i < 20 ? "tuning" : "holdout",
        });
    }
    writeFileSync(join(docs, code + ".md"), "# " + topic + "\n\n" + body);
  }
  const current = await Promise.all(
    accounts.map((email) =>
      simpleParser("Subject: Current\r\n\r\nWhen?").then((m) =>
        persistMail(email, "current", m, new Date("2026-01-02")),
      ),
    ),
  );
  await indexDocuments(100);
  const baseline = db.prepare(
    "SELECT c.message_id id FROM email_chunks_fts JOIN email_chunks c ON c.chunk_id=email_chunks_fts.rowid WHERE email_chunks_fts MATCH ? AND c.account_email=? AND c.received_at<=? ORDER BY bm25(email_chunks_fts) LIMIT 5",
  );
  const scores = new Map<string, number>();
  for (const mode of ["baseline", "lexical", "hybrid"]) {
    if (mode === "hybrid") {
      lexical = false;
      for (let i = 0; i < 6; i++) {
        for (const email of accounts) await indexEmbeddings(email, "");
        await indexDocuments(100);
      }
      assert.equal(
        db.prepare("SELECT count(*) n FROM passage_vec").get()!.n,
        60,
      );
      assert.equal(
        db.prepare("SELECT count(*) n FROM email_chunks_vec").get()!.n,
        120,
      );
    }
    for (const split of ["tuning", "holdout"]) {
      for (const kind of mode === "baseline"
        ? ["mail"]
        : ["mail", "documents"]) {
        const latencies: number[] = [],
          ranks: number[] = [];
        const count = calls;
        for (const f of fixtures.filter((f) => f.split === split)) {
          const m = current.find((t) => t.account === f.account)!;
          const start = performance.now();
          let rank;
          if (mode === "baseline")
            rank = baseline
              .all(ftsQuery(f.query), f.account, m.receivedAt)
              .findIndex((r) => r.id === f.id);
          else if (kind === "mail") {
            const { memory } = await retrieve(m, [f.query]);
            assert.ok(
              memory.every(
                (r) =>
                  db
                    .prepare(
                      "SELECT account_email FROM email_chunks WHERE chunk_id=?",
                    )
                    .get(r.id.slice(6))!.account_email === f.account &&
                  !r.text.includes("PA9000"),
              ),
            );
            rank = memory.findIndex((r) => r.text.includes(f.code));
          } else {
            const { citations } = await documentEvidence({ query: f.query });
            rank = citations.findIndex((r) => r.title === f.code + ".md");
          }
          latencies.push(performance.now() - start);
          ranks.push(rank + 1);
        }
        latencies.sort((a, b) => a - b);
        const mean = (fn: (n: number) => number) =>
          ranks.reduce((a, n) => a + fn(n), 0) / ranks.length;
        const recall = mean((n) => Number(n > 0));
        scores.set([mode, split, kind].join("/"), recall);
        t.diagnostic(
          JSON.stringify({
            mode,
            split,
            kind,
            n: ranks.length,
            recall,
            mrr: mean((n) => (n ? 1 / n : 0)),
            ndcg: mean((n) => (n ? 1 / Math.log2(n + 1) : 0)),
            p50ms: latencies[Math.floor(0.5 * ranks.length)].toFixed(2),
            p95ms: latencies[Math.floor(0.95 * ranks.length)].toFixed(2),
            modelCalls: calls - count,
          }),
        );
        if (kind === "documents") assert.ok(recall >= 0.9);
        else assert.ok(recall >= scores.get("baseline/" + split + "/mail")!);
      }
    }
  }
  process.env.OLLAMA_EMBED_MODEL = "fixture-2";
  await indexEmbeddings(accounts[0], "");
  assert.notEqual(setting("rag_embedding_model"), generation());
  assert.equal(
    db.prepare("SELECT count(*) n FROM email_chunks_vec").get()?.n,
    120,
  );
  for (let i = 0; i < 6; i++)
    for (const email of accounts) await indexEmbeddings(email, "");
  assert.equal(setting("rag_embedding_model"), generation());
  assert.equal(
    db.prepare("SELECT count(*) n FROM email_chunks_vec").get()?.n,
    120,
  );
});
