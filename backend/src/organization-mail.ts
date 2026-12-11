import { matchesEvidence, type Operation } from "./agent-types.js";
import type { AgentMail } from "./mail-context.js";
import { hasAccountAction } from "./mail-triage.js";
import { db } from "./store.js";
import { verificationDay } from "./verification-mail.js";

export function storeAccountActions(mail: AgentMail, operations: Operation[]) {
  if (mail.senderKind !== "organization" || !mail.organization) return;
  const confirmed = operations.filter(
    (op) =>
      op.action_type === "FLAG_ACCOUNT_ACTION" &&
      matchesEvidence(op.evidence, [mail.body, mail.subject]) &&
      hasAccountAction(mail.subject, op.evidence),
  );
  if (!confirmed.length) return;
  const explicit = new Map<string, string>();
  const text = (mail.subject + "\n" + mail.body).toLowerCase();
  for (const op of confirmed) {
    if (op.action_type !== "FLAG_ACCOUNT_ACTION" || !op.account_identifier)
      continue;
    const identifier = op.account_identifier;
    const key = identifier.replace(/^@/, "").normalize("NFKC").toLowerCase();
    if (
      !/^[\p{L}\p{N}_.+-]+(?:@[\p{L}\p{N}.-]+)?$/u.test(key) ||
      [
        mail.sender,
        mail.organization,
        "account",
        "profile",
        "username",
        "unknown",
        "your",
        "user",
      ].includes(key)
    )
      continue;
    const token = key.replace(/[.*+?^$\{\}()|[\]\\]/g, "\\$&");
    if (
      new RegExp(
        "(^|[^\\p{L}\\p{N}_.@+-])@?" + token + "($|[^\\p{L}\\p{N}_@+-])",
        "iu",
      ).test(text)
    ) {
      // Keep an account only when the email explicitly labels it or writes it as a handle.
      if (
        new RegExp(
          "(?:\\b(?:account|profile|handle|username|user name|user id|account id)(?:\\s+(?:name|email|for|is))?\\s*[:=]?\\s*[\"'(<]?@?" +
            token +
            "(?![\\p{L}\\p{N}_@+-])|(?:^|[^\\p{L}\\p{N}_.])@" +
            token +
            "(?![\\p{L}\\p{N}_@+-]))",
          "iu",
        ).test(text)
      )
        explicit.set(key, identifier);
    }
  }
  if (
    db
      .prepare(
        "SELECT 1 FROM organization_mail_flags WHERE message_id=? AND category='account_action' AND account_key<>''",
      )
      .get(mail.id)
  )
    return;
  const put = db.prepare(
    "INSERT OR IGNORE INTO organization_mail_flags VALUES(?,'account_action',?,?,?,?)",
  );
  if (!explicit.size)
    put.run(mail.id, mail.organization, "", "", mail.receivedAt);
  else {
    db.prepare(
      "DELETE FROM organization_mail_flags WHERE message_id=? AND category='account_action' AND account_key=''",
    ).run(mail.id);
    for (const [key, identifier] of explicit)
      put.run(mail.id, mail.organization, key, identifier, mail.receivedAt);
  }
}

export function organizationMailSummary() {
  const day = verificationDay();
  return {
    otp_count:
      db
        .prepare(
          "SELECT count(*) AS count FROM organization_mail_flags WHERE category='otp' AND received_at>=? AND received_at<?",
        )
        .get(...day)?.count ?? 0,
    recent_otp: db
      .prepare(
        "SELECT organization,received_at FROM organization_mail_flags WHERE category='otp' AND received_at>=? AND received_at<? ORDER BY received_at DESC LIMIT 20",
      )
      .all(...day),
    account_actions: db
      .prepare(
        "SELECT organization,MIN(account_identifier) AS account_identifier,count(*) AS count,max(received_at) AS last_received_at FROM organization_mail_flags WHERE category='account_action' AND account_key<>'' GROUP BY organization,account_key ORDER BY organization,count DESC,account_key",
      )
      .all(),
    unassigned: db
      .prepare(
        "SELECT organization,count(*) AS count,max(received_at) AS last_received_at FROM organization_mail_flags WHERE category='account_action' AND account_key='' GROUP BY organization ORDER BY count DESC,organization",
      )
      .all(),
  };
}
