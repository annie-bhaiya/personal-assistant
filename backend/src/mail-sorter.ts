import {
  api,
  ApiError,
  provider,
  ReconnectRequiredError,
} from "./providers.js";
import { db, enqueue } from "./store.js";
import { hasAccountAction } from "./mail-triage.js";
import type { AgentMail } from "./mail-context.js";

type Signals = Pick<
  AgentMail,
  "subject" | "body" | "verification" | "senderKind"
>;
export function classifySort(
  mail: Signals,
  broadcast: boolean,
  promotionsTab = false,
) {
  const text = mail.subject + "\n" + mail.body;
  const personalAsk =
    /\b(?:can|could|would|will) (?:we|you) (?:please )?(?:meet|chat|review|look at|give feedback)|\b(?:your feedback|your thoughts|meet with you|our meeting|one.on.one|please review|schedule a call)\b/i;
  if (
    mail.verification ||
    /\b(?:receipt|invoice|order confirmation|payment received|registration confirmed|booking confirmation|appointment reminder)\b/i.test(
      mail.subject,
    ) ||
    hasAccountAction(mail.subject, mail.body) ||
    personalAsk.test(text)
  )
    return "keep";
  const eventWords =
    /\b(?:events?|seminars?|webinars?|workshops?|lectures?|meets?|meetups?|meetings?|speaker series|panel discussion|guest talk|symposi(?:um|a)|conferences?|colloqui(?:um|a))\b/i;
  const event =
    eventWords.test(mail.subject) ||
    (eventWords.test(mail.body) &&
      /\b(?:invited|join us|register now|invitation)\b/i.test(mail.body));
  const promotion =
    promotionsTab ||
    /\b(?:special offer|limited.time offer|flash sale|promo code|discount code|shop now|buy now|exclusive offer|sale ends|advertisements?|clearance sale|sponsored promotion)\b/i.test(
      text,
    );
  if (!event && !promotion) return "keep";
  if (
    event &&
    /\b(?:entrepreneur\w*|start.?ups?|founders?|venture capital|AI|ML|NLP|artificial intelligence|machine learning|deep learning|LLMs?|CS|CSE|computer science|computer vision|computing|software|programming|algorithms?|robotics|quantum|cybersecurity|data science|data structures?|neural networks?)\b/i.test(
      text,
    )
  )
    return "keep";
  if (mail.senderKind === "individual" || !broadcast) return "review";
  // An unrecognized event topic needs a human decision.
  if (
    event &&
    !/\b(?:yoga|poetry|dance|music|cooking|sports|literature|history|biology|chemistry|geology|botany|fashion|fitness|wellness|photography|painting|theatre)\b/i.test(
      text,
    )
  )
    return "review";
  return "trash";
}

export async function sortIncoming(
  mail: AgentMail,
  broadcast: boolean,
  promotionsTab: boolean,
) {
  const existing = db
    .prepare("SELECT status FROM mail_sort WHERE message_id=?")
    .get(mail.id);
  if (existing)
    return existing.status === "pending" || existing.status === "trashed";
  const decision = classifySort(mail, broadcast, promotionsTab);
  if (decision === "keep") return false;
  if (provider(mail.account) === "microsoft") {
    try {
      await api(
        mail.account,
        "/v1.0/me/mailFolders/inbox/messages/" +
          encodeURIComponent(mail.providerId) +
          "?$select=id",
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return false;
      throw error;
    }
  }
  db.exec("BEGIN");
  try {
    db.prepare("INSERT INTO mail_sort(message_id,status) VALUES(?,?)").run(
      mail.id,
      decision === "trash" ? "pending" : "review",
    );
    if (decision === "trash") enqueue("sort-trash", mail.id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return decision === "trash";
}

export async function trashSortedMessage(id: string) {
  const row = db
    .prepare(
      `SELECT account_email,provider_id,subject FROM email_messages JOIN mail_sort
    ON message_id=id WHERE id=? AND status='pending'`,
    )
    .get(id);
  if (!row) return;
  const email = String(row.account_email);
  const message = encodeURIComponent(String(row.provider_id));
  const verification = row.subject === "Verification notice";
  let status = "trashed";
  try {
    if (provider(email) === "google") {
      const path = "/gmail/v1/users/me/messages/" + message;
      const current = await api(
        email,
        path + "?format=minimal&fields=labelIds",
      );
      if (current.labelIds?.includes("TRASH")) status = "trashed";
      else if (
        verification
          ? current.labelIds?.some((label: string) =>
              ["SENT", "DRAFT"].includes(label),
            )
          : !current.labelIds?.includes("INBOX") ||
            current.labelIds.includes("STARRED")
      )
        status = "kept";
      else await api(email, path + "/trash", { method: "POST" });
    } else {
      const path = verification
        ? "/v1.0/me/messages/"
        : "/v1.0/me/mailFolders/inbox/messages/";
      if (verification) {
        const current = await api(
          email,
          path + message + "?$select=parentFolderId",
        );
        const deleted = await api(
          email,
          "/v1.0/me/mailFolders/deleteditems?$select=id",
        );
        if (current.parentFolderId && current.parentFolderId === deleted.id) {
          db.prepare(
            "UPDATE mail_sort SET status='trashed' WHERE message_id=?",
          ).run(id);
          return;
        }
      }
      const moved = await api(email, path + message + "/move", {
        method: "POST",
        body: JSON.stringify({ destinationId: "deleteditems" }),
      });
      if (typeof moved?.id === "string")
        db.prepare("INSERT OR IGNORE INTO messages VALUES(?,?)").run(
          email,
          moved.id,
        );
    }
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) status = "gone";
    else if (
      error instanceof ReconnectRequiredError ||
      (error instanceof ApiError && error.status === 403)
    )
      status = "needs_access";
    else throw error;
  }
  db.prepare("UPDATE mail_sort SET status=? WHERE message_id=?").run(
    status,
    id,
  );
}
