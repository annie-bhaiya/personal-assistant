import type { ParsedMail } from "mailparser";
import { db, seal } from "./store.js";
import { hash } from "./extract.js";
import { config } from "./config.js";
import { saveVerification } from "./verification-mail.js";
import {
  classifySender,
  hasVerificationSecret,
  organizationEmailText,
} from "./mail-triage.js";

export function splitQuotes(text: string) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const current: string[] = [];
  const quoted: string[] = [];
  let history = false;
  for (const [index, line] of lines.entries()) {
    if (
      /^\s*(?:On .{1,300}wrote:|[-_]{2,}\s*(?:Original Message|Forwarded message)\s*[-_]*|Begin forwarded message:)\s*$/i.test(
        line,
      ) ||
      (/^\s*From:\s*.+/i.test(line) &&
        lines
          .slice(index + 1, index + 6)
          .some((next) => /^\s*(Sent|Date):/i.test(next)))
    )
      history = true;
    (history || /^\s*>/.test(line) ? quoted : current).push(line);
  }
  return {
    current: current.join("\n").trim(),
    quoted: quoted.join("\n").trim(),
  };
}

function mailbox(value: string | undefined) {
  return (value || "").trim().toLowerCase();
}

export type MailAttachment = {
  id: string;
  name: string;
  mime: string;
  text: string;
  data: string | null;
  digest?: string;
};
export type AgentMail = ReturnType<typeof persistMail>;

export function persistMail(
  account: string,
  providerId: string,
  mail: ParsedMail,
  providerDate?: Date,
  read?: boolean,
) {
  const id = hash(JSON.stringify([account, providerId]));
  const refs = (
    Array.isArray(mail.references)
      ? mail.references
      : (mail.references || "").split(/\s+/)
  )
    .filter(Boolean)
    .slice(0, 100);
  const linked = [mail.inReplyTo, ...refs].filter(Boolean) as string[];
  const existing = db
    .prepare("SELECT thread_id FROM email_messages WHERE id=?")
    .get(id);
  const knownThread = linked
    .map(
      (ref) =>
        db
          .prepare(
            "SELECT thread_id FROM email_messages WHERE account_email=? AND rfc_message_id=? LIMIT 1",
          )
          .get(account, ref)?.thread_id,
    )
    .find((thread): thread is string => typeof thread === "string");
  const thread =
    knownThread ||
    String(
      existing?.thread_id ||
        hash(
          account +
            ":" +
            (refs[0] || mail.inReplyTo || mail.messageId || providerId),
        ),
    );
  const sender = mailbox(mail.from?.value[0]?.address);
  const identity = classifySender(mail);
  const replyTo = mailbox(mail.replyTo?.value[0]?.address) || sender;
  const date =
    providerDate && Number.isFinite(+providerDate)
      ? providerDate
      : mail.date && Number.isFinite(+mail.date)
        ? mail.date
        : new Date();
  const receivedAt = date.toISOString();
  const originalSubject = mail.subject?.slice(0, 500) || "";
  const { current, quoted } = splitQuotes(
    mail.text ||
      (identity.senderKind === "organization" && mail.html
        ? organizationEmailText(mail.html)
        : ""),
  );
  const verification = hasVerificationSecret(
    originalSubject,
    current,
    mail.html || "",
  );
  const subject = verification ? "Verification notice" : originalSubject;
  const body = verification ? "" : current.slice(0, 16000);
  let bytes = 0;
  const attachments = (verification ? [] : mail.attachments)
    .filter(
      (item) =>
        item.contentType !== "text/calendar" &&
        !item.filename?.toLowerCase().endsWith(".ics") &&
        item.contentDisposition !== "inline",
    )
    .slice(0, 8)
    .map((item, index): MailAttachment => {
      const name = (item.filename || "Attachment " + (index + 1)).slice(0, 260);
      const plain =
        /^(text\/(plain|markdown|csv|tab-separated-values)|application\/json)$/i.test(
          item.contentType,
        );
      const text = plain
        ? item.content.toString("utf8", 0, 16000).slice(0, 4000)
        : "";
      if (hasVerificationSecret(name, text))
        return {
          id: String(index + 1),
          name: "Private attachment",
          mime: item.contentType,
          text: "",
          data: null,
        };
      bytes += item.size;
      return {
        id: String(index + 1),
        name,
        mime: item.contentType,
        digest: hash(item.content.toString("base64")),
        text,
        data:
          (config.ALLOWED_FILE_ROOTS || config.AGENT_REPLY_DRAFTS === "1") &&
          item.size > 0 &&
          bytes <= 8 * 1024 * 1024
            ? seal(item.content.toString("base64"))
            : null,
      };
    });
  db.prepare(
    `INSERT INTO email_messages VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET thread_id=excluded.thread_id, attachments_json=excluded.attachments_json,
      sender=excluded.sender,reply_to=excluded.reply_to,subject=excluded.subject,current_turn_text=excluded.current_turn_text,quoted_history_text=excluded.quoted_history_text`,
  ).run(
    id,
    providerId,
    account,
    thread,
    mail.messageId || null,
    mail.inReplyTo || null,
    JSON.stringify(refs),
    sender,
    replyTo,
    subject,
    receivedAt,
    body,
    verification || hasVerificationSecret("", quoted)
      ? ""
      : quoted.slice(0, 16000),
    JSON.stringify(attachments),
  );
  db.prepare(
    `INSERT INTO mail_sender_identity VALUES(?,?,?,?) ON CONFLICT(message_id) DO UPDATE SET
     sender_name=excluded.sender_name,sender_kind=excluded.sender_kind,organization=excluded.organization`,
  ).run(id, identity.senderName, identity.senderKind, identity.organization);
  const recipients = (field: ParsedMail["to"]) =>
    JSON.stringify(
      [field ?? []]
        .flat()
        .flatMap((v) => v.value.map((a) => mailbox(a.address)))
        .filter(Boolean),
    );
  db.prepare("INSERT OR REPLACE INTO mail_metadata VALUES(?,?,?,?)").run(
    id,
    recipients(mail.to),
    recipients(mail.cc),
    read == null ? null : Number(read),
  );
  if (verification) {
    db.prepare("DELETE FROM mail_revisions WHERE message=?").run(id);
    if (sender !== account)
      saveVerification(
        id,
        receivedAt,
        originalSubject,
        current,
        mail.html || "",
      );
    db.prepare("DELETE FROM email_chunks WHERE message_id=?").run(id);
    if (identity.senderKind === "organization" && identity.organization) {
      db.prepare(
        `INSERT OR IGNORE INTO organization_mail_flags(message_id,category,organization,received_at)
        VALUES(?,'otp',?,?)`,
      ).run(id, identity.organization, receivedAt);
    }
  }
  if (mail.messageId) {
    db.prepare(
      `UPDATE email_messages SET thread_id=? WHERE account_email=? AND thread_id IN (
      SELECT thread_id FROM email_messages WHERE account_email=? AND in_reply_to=?
    )`,
    ).run(thread, account, account, mail.messageId);
  }
  return {
    id,
    providerId,
    account,
    thread,
    sender,
    ...identity,
    verification,
    replyTo,
    subject,
    receivedAt,
    body,
    attachments,
  };
}
