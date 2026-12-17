import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
Object.assign(process.env, {
  DOTENV_CONFIG_PATH: "/dev/null",
  PERSONAL_CONTEXT_PATH: "/dev/null",
  DATABASE_PATH: ":memory:",
  TOKEN_ENCRYPTION_KEY: "ab".repeat(32),
  GOOGLE_ACCOUNTS: "user@example.org",
  GOOGLE_TARGET_ACCOUNT: "user@example.org",
  MICROSOFT_ACCOUNTS: "",
  OLLAMA_SERVICE_KEY: "",
});
const tmp = mkdtempSync(join(tmpdir(), "pa-preview-"));
process.env.PERSONAL_CONTEXT_PATH = join(tmp, "profile.json");
writeFileSync(process.env.PERSONAL_CONTEXT_PATH, "{}");
const { chat } = await import("../src/chat.js");
const { registry } = await import("../src/chat-registry.js");
const { resultSchemas } = await import("../src/chat-results.js");
const { digest } = await import("../src/harness.js");
const { db, seal } = await import("../src/store.js");
const app = express();
app.use(express.json(), chat);
app.use(
  (
    err: any,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => res.status(err.status || 400).json({ error: "rejected" }),
);
const server = app.listen(0, "127.0.0.1");
await new Promise((done) => server.once("listening", done));
after(() => {
  server.close();
  db.close();
  rmSync(tmp, { recursive: true, force: true });
});
const session = randomUUID(),
  conversation = randomUUID();
db.prepare("INSERT INTO conversations VALUES(?,'Test',0,0)").run(conversation);
const post = (turn: string, token: string) =>
  fetch("http://127.0.0.1:" + (server.address() as any).port + "/confirm", {
    method: "POST",
    headers: { "X-Chat-Session": session, "Content-Type": "application/json" },
    body: JSON.stringify({ conversation, turn, token }),
  });
for (const { action, write } of registry) {
  test(
    action +
      " result shape" +
      (write ? ", expiry, cancellation, stale target and replay" : ""),
    async () => {
      assert.ok(!resultSchemas[action].safeParse({ untrusted: true }).success);
      if (!write) return;
      const turn = randomUUID(),
        token = randomUUID();
      const receipt = {
        turn,
        conversation,
        results: [{ action, state: "result", data: { receipt: randomUUID() } }],
      };
      db.prepare(
        "INSERT INTO runs VALUES(?,'chat',?,'revision','v1','preview',?,0)",
      ).run(
        turn,
        digest(session),
        seal({ steps: [{ action, args: {}, dependsOn: [] }] }),
      );
      db.prepare(
        "INSERT INTO chat_messages(conversation,turn,role,body,created) VALUES(?,?,'assistant',?,0)",
      ).run(
        conversation,
        turn,
        JSON.stringify({ results: [{ action, state: "preview" }] }),
      );
      db.prepare(
        "INSERT INTO previews VALUES(?,?,?,?,?,?,?,0,'preview',NULL)",
      ).run(
        token,
        digest(session),
        conversation,
        turn,
        action,
        seal({
          account: "user@example.org",
          id: "missing",
          eventId: "missing",
          messageId: "missing",
          model: null,
        }),
        "stale",
      );
      assert.equal((await post(turn, token)).status, 409);
      db.prepare(
        "UPDATE previews SET expires=?,state='cancelled' WHERE token=?",
      ).run(Date.now() + 60000, token);
      assert.equal((await post(turn, token)).status, 409);
      db.prepare("UPDATE previews SET state='preview' WHERE token=?").run(
        token,
      );
      assert.ok((await post(turn, token)).status >= 400);
      db.prepare(
        "UPDATE previews SET state='result',receipt=? WHERE token=?",
      ).run(JSON.stringify(receipt), token);
      assert.deepEqual(await (await post(turn, token)).json(), receipt);
      assert.equal(db.prepare("SELECT count(*) n FROM jobs").get()!.n, 0);
    },
  );
}
