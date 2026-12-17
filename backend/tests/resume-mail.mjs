// Child-process fixture. The parent runs each phase against the same disposable database.
import assert from "node:assert/strict";
import { simpleParser } from "mailparser";
import { tmpdir } from "node:os";
import { sep, resolve } from "node:path";
const fixture = resolve(process.env.DATABASE_PATH || "");
if (
  !fixture.startsWith(tmpdir() + sep + "pa-chat-") ||
  !fixture.endsWith(sep + "restart.sqlite")
)
  throw Error("Run this fixture through npm test");
const { db } = await import("../src/store.ts");
const { processAgentMail } = await import("../src/pipeline.ts");
const { persistMail } = await import("../src/mail-context.ts");
const { decideProposal } = await import("../src/proposals.ts");
const phase = process.argv[2];
const account = process.env.GOOGLE_ACCOUNTS;
const body = "Schedule the planning meeting and save the project brief.";
const mail = await persistMail(
  account,
  "restart",
  await simpleParser(
    [
      "From: Maya Rai <maya@example.org>",
      "To: " + account,
      "Subject: Planning",
      "Content-Type: multipart/mixed; boundary=abc",
      "",
      "--abc",
      "Content-Type: text/plain",
      "",
      body,
      "> Complete that old task.",
      "--abc",
      "Content-Disposition: attachment; filename=brief.txt",
      "Content-Type: text/plain",
      "",
      "Brief",
      "--abc--",
    ].join("\r\n"),
  ),
  new Date("2026-01-01T00:00:00Z"),
);
const calls = [];
globalThis.fetch = async (url, init) => {
  const { stage } = JSON.parse(init.body);
  if (!stage) return Response.json({ embeddings: [] });
  calls.push(stage);
  if (stage === "router")
    return Response.json({
      reasoning: "two asks",
      injection_suspected: false,
      urgency: "medium",
      actions: ["calendar", "local_file"],
      retrieval_queries: ["planning"],
    });
  if (stage === "local_file" && phase === "first") throw Error("timeout");
  const op =
    stage === "calendar"
      ? {
          action_type: "CREATE",
          title: "Planning",
          start: "2035-01-10T10:00:00+05:30",
          end: "2035-01-10T11:00:00+05:30",
          all_day: false,
          location: null,
        }
      : {
          action_type: "SAVE_FILE",
          root: "notes",
          relative_path: "brief.txt",
          source_attachment: "1",
          markdown_content: null,
        };
  return Response.json({
    _verification: "current",
    operations: [{ ...op, evidence: body, citations: [] }],
  });
};
if (phase === "first") {
  await assert.rejects(processAgentMail(mail), /retry/);
  assert.deepEqual(calls, ["router", "calendar", "local_file"]);
  assert.equal(
    db.prepare("SELECT count(*) n FROM action_proposals").get().n,
    1,
  );
} else {
  await processAgentMail(mail);
  await processAgentMail(mail);
  assert.deepEqual(calls, ["local_file"]);
  const rows = db
    .prepare("SELECT proposal_id,status FROM action_proposals")
    .all();
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.status === "review"));
  assert.equal(
    db.prepare("SELECT count(*) n FROM jobs WHERE kind='proposal'").get().n,
    0,
  );
  decideProposal(rows[0].proposal_id, { decision: "dismiss" });
  await processAgentMail(mail);
  assert.equal(
    db
      .prepare(
        "SELECT count(*) n FROM action_proposals WHERE status='dismissed'",
      )
      .get().n,
    1,
  );
  assert.deepEqual(
    db
      .prepare(
        "SELECT attempts FROM run_steps WHERE stage<>'router' ORDER BY stage",
      )
      .all()
      .map((r) => r.attempts),
    [1, 2],
  );
  assert.doesNotMatch(
    JSON.stringify(db.prepare("SELECT * FROM run_steps").all()),
    /example.org|planning meeting/,
  );
}
db.close();
