import { db } from "./store.js";
import { createHash } from "node:crypto";
import type { AgentMail } from "./mail-context.js";

export function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
export function revision(m: AgentMail) {
  return digest([
    m.account,
    m.id,
    m.sender,
    m.replyTo,
    m.subject,
    m.body,
    m.attachments.map((a) => [a.id, a.name, a.mime, a.text, a.digest]),
  ]);
}
export function atomic<T>(fn: () => T) {
  db.exec("SAVEPOINT operation");
  try {
    const value = fn();
    db.exec("RELEASE operation");
    return value;
  } catch (error) {
    db.exec("ROLLBACK TO operation; RELEASE operation");
    throw error;
  }
}
export function beginStep(run: string, stage: string) {
  const row = db
    .prepare(
      `INSERT INTO run_steps(run,stage,status,attempts,started) VALUES(?,?,'running',1,?)
 ON CONFLICT(run,stage) DO UPDATE SET status='running',attempts=attempts+1,started=excluded.started
 WHERE status NOT IN ('done','rejected','exhausted') RETURNING attempts`,
    )
    .get(run, stage, Date.now());
  return Number(row?.attempts || 0);
}
export function endStep(
  run: string,
  stage: string,
  status: string,
  refs: string[] = [],
  reason = status,
) {
  db.prepare(
    "UPDATE run_steps SET status=?,elapsed=?-started,refs=?,reason=? WHERE run=? AND stage=?",
  ).run(status, Date.now(), JSON.stringify(refs), reason, run, stage);
}
