import { DateTime } from "luxon";
import { db, enqueue, seal, unseal } from "./store.js";
import { verificationDetails } from "./mail-triage.js";
import { zone } from "./meals.js";

export function verificationDay() {
  const day = DateTime.now().setZone(zone).startOf("day");
  return [
    day.toUTC().toISO()!,
    day.plus({ days: 1 }).toUTC().toISO()!,
  ] as const;
}
const redactedNotice =
  "e.subject='Verification notice' AND e.current_turn_text='' AND e.quoted_history_text='' AND e.attachments_json='[]'";

export function saveVerification(
  id: string,
  receivedAt: string,
  subject: string,
  body: string,
  html: string,
) {
  const [start, end] = verificationDay();
  if (receivedAt < start || receivedAt >= end) return;
  db.prepare("INSERT OR REPLACE INTO verification_details VALUES(?,?)").run(
    id,
    seal(verificationDetails(subject, body, html)),
  );
}

export function verificationInbox() {
  return db
    .prepare(
      `SELECT e.id AS noticeId,e.account_email AS account,e.received_at,COALESCE(NULLIF(i.organization,''),e.sender) AS organization,d.payload
    FROM email_messages e
    LEFT JOIN verification_details d ON d.message_id=e.id
    LEFT JOIN mail_sender_identity i ON i.message_id=e.id
    WHERE ${redactedNotice} AND e.sender<>e.account_email AND e.received_at>=? AND e.received_at<?
    ORDER BY e.received_at DESC`,
    )
    .all(...verificationDay())
    .map(({ payload, ...row }) => ({
      ...row,
      ...(typeof payload === "string"
        ? unseal(payload)
        : { code: null, link: null }),
    }));
}

export function scheduleVerificationMail() {
  const [start, end] = verificationDay();
  db.exec("SAVEPOINT verification_schedule");
  try {
    db.prepare(
      `DELETE FROM verification_details WHERE message_id IN
      (SELECT id FROM email_messages WHERE received_at<?)`,
    ).run(start);
    const expired = db
      .prepare(
        `INSERT OR IGNORE INTO mail_sort(message_id,status)
      SELECT e.id,'pending' FROM email_messages e JOIN accounts a ON a.email=e.account_email
      WHERE ${redactedNotice} AND e.sender<>e.account_email AND e.received_at<?
      RETURNING message_id`,
      )
      .all(start);
    for (const row of expired) enqueue("sort-trash", String(row.message_id));
    db.prepare(
      `INSERT OR IGNORE INTO jobs(kind,email,available)
      SELECT 'verification-read',e.id,? FROM email_messages e JOIN accounts a ON a.email=e.account_email
      WHERE ${redactedNotice} AND e.sender<>e.account_email AND e.received_at>=? AND e.received_at<?
        AND a.reconnect_required=0 AND NOT EXISTS (SELECT 1 FROM verification_details WHERE message_id=e.id)`,
    ).run(Date.now(), start, end);
    db.exec("RELEASE verification_schedule");
  } catch (error) {
    db.exec("ROLLBACK TO verification_schedule; RELEASE verification_schedule");
    throw error;
  }
}

export function needsVerificationDetails(id: string) {
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM email_messages e WHERE id=? AND ${redactedNotice}
    AND received_at>=? AND received_at<? AND NOT EXISTS
      (SELECT 1 FROM verification_details WHERE message_id=e.id)`,
      )
      .get(id, ...verificationDay()),
  );
}
