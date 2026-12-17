import { simpleParser } from "mailparser";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { config } from "./config.js";
import { account, db, unseal } from "./store.js";
import {
  api,
  provider,
  microsoftMailWriteGranted,
  googleGmailPermissionsGranted,
} from "./providers.js";
import { message, requireRecord, type Args } from "./chat-reads.js";
import { digest, revision } from "./harness.js";
import { ProposalError } from "./policy.js";
import type { Action } from "./chat-registry.js";
import { hasVerificationSecret } from "./mail-triage.js";

const gmail = "/gmail/v1/users/me/",
  graph = "/v1.0/me/messages";
const draftPath = (a: Args) =>
  (provider(a.account) === "google" ? gmail + "drafts" : graph) +
  (a.draftId ? "/" + encodeURIComponent(a.draftId) : "");
export function grant(email: string, send = false) {
  const row = account(email),
    google = provider(email) === "google";
  if (
    !row ||
    row.reconnect_required ||
    !(google
      ? googleGmailPermissionsGranted(row)
      : microsoftMailWriteGranted(row)) ||
    (!google &&
      send &&
      !String(unseal(row.tokens).scope)
        .split(/[\s/]+/)
        .includes("Mail.Send"))
  )
    throw new ProposalError(
      "Reconnect this mailbox with the required mail permissions",
    );
}
export function track(email: string, id: string) {
  db.prepare("INSERT OR REPLACE INTO tracked_drafts VALUES(?,?,?,'draft')").run(
    email,
    id,
    Date.now(),
  );
}
function tracked(a: Args) {
  return requireRecord(
    db
      .prepare(
        "SELECT * FROM tracked_drafts WHERE account=? AND id=? AND state='draft'",
      )
      .get(a.account, a.draftId),
    "This draft is unavailable or already submitted. Check the provider.",
  );
}
function files(a: Args) {
  let bytes = 0;
  return (a.attachments || []).map((ref: Args) => {
    const item = requireRecord(
      message({ ...ref, account: a.account }).attachments.find(
        (t) => t.id === ref.attachmentId && t.name === ref.name && t.data,
      ),
    );
    if (/[\r\n"]/.test(item.name))
      throw new ProposalError("Invalid attachment name");
    const data = String(unseal(item.data!));
    bytes += data.length;
    if (bytes > 4_000_000)
      throw new ProposalError("Choose smaller attachments");
    return { name: item.name, data };
  }) as { name: string; data: string }[];
}
const lists = ["to", "cc", "bcc"];
function recipients(d: Args) {
  return lists.flatMap((k) => d[k]);
}
export async function getDraft(a: Args) {
  tracked(a);
  const google = provider(a.account) === "google";
  const data = await api(
    a.account,
    draftPath(a) + (google ? "?format=raw" : "?$expand=attachments"),
    { redirect: "error" },
  );
  if (data?.id !== a.draftId) throw new ProposalError("Draft identity changed");
  const result: Args = {
    account: a.account,
    draftId: a.draftId,
    version: digest(data),
  };
  if (google) {
    const mail = await simpleParser(
      Buffer.from(data.message.raw, "base64url"),
      { skipHtmlToText: true, skipTextToHtml: true },
    );
    for (const k of lists)
      result[k] = [(mail as Args)[k] || []]
        .flat()
        .flatMap((h) => h.value.map((v: Args) => v.address));
    Object.assign(result, {
      subject: mail.subject || "",
      bodyText: mail.text || "",
      attachments: mail.attachments.map((t) => ({
        name: t.filename,
        size: t.size,
        hash: digest(t.content.toString("base64")),
      })),
      richText: !!mail.html,
      reply: !!mail.inReplyTo,
    });
  } else {
    if (
      !data.isDraft ||
      data.attachments?.length > 8 ||
      data["attachments@odata.nextLink"]
    )
      throw new ProposalError("Draft cannot be fully inspected");
    for (const k of lists)
      result[k] = (data[k + "Recipients"] || []).map(
        (r: Args) => r.emailAddress.address,
      );
    Object.assign(result, {
      subject: data.subject,
      bodyText: data.body.content,
      richText: data.body.contentType.toLowerCase() !== "text",
      attachments: data.attachments.map((t: Args) => ({
        name: t.name,
        size: t.size,
        hash: digest(t.contentBytes),
      })),
    });
  }
  if (
    hasVerificationSecret(result.subject, result.bodyText) ||
    result.bodyText.length > 20000
  )
    throw new ProposalError("Inspect this draft privately in the provider");
  return result;
}
export async function readDrafts(action: Action, a: Args) {
  grant(a.account);
  if (action === "mail.getDraft") return getDraft(a);
  const rows = db
    .prepare(
      "SELECT id,updated FROM tracked_drafts WHERE account=? AND state='draft' ORDER BY updated DESC",
    )
    .all(a.account);
  const result = [];
  for (const r of rows) {
    const d = await getDraft({ account: a.account, draftId: r.id });
    if (
      (a.subjectContains &&
        !d.subject.toLowerCase().includes(a.subjectContains.toLowerCase())) ||
      (a.recipient && !recipients(d).includes(a.recipient))
    )
      continue;
    result.push({
      draftId: d.draftId,
      version: d.version,
      subject: d.subject,
      to: d.to,
      updatedAt: new Date(Number(r.updated)).toISOString(),
    });
  }
  return result;
}
export async function remotePreview(action: Action, a: Args): Promise<Args> {
  grant(a.account, action === "mail.sendDraft");
  if (action === "mail.archive" || action === "mail.setRead") {
    const m = message(a);
    return { ...a, subject: m.subject, sender: m.sender, version: revision(m) };
  }
  if (config.AGENT_REPLY_DRAFTS !== "1")
    throw new ProposalError("Enable provider drafts first");
  if (a.draftId) {
    const current = await getDraft(a);
    if (action === "mail.sendDraft") {
      if (
        current.richText ||
        !current.subject.trim() ||
        !current.bodyText.trim() ||
        !recipients(current).length ||
        !recipients(current).every((x) => z.email().safeParse(x).success)
      )
        throw new ProposalError(
          "Review a plain-text draft with subject, body and valid recipients",
        );
      return current;
    }
    if (
      current.reply ||
      current.richText ||
      current.attachments.length ||
      (provider(a.account) === "microsoft" && a.changes.attachments)
    )
      throw new ProposalError(
        "Edit this draft in your provider to preserve its content",
      );
    return {
      current,
      proposed: { ...current, ...a.changes },
      hashes: files({ ...a, ...a.changes }).map(digest),
    };
  }
  const draft: Args = {
    to: [],
    cc: [],
    bcc: [],
    attachments: [],
    subject: "",
    ...a,
  };
  if (action === "mail.forwardDraft") {
    const m = message(a);
    draft.subject = "Fwd: " + m.subject;
    draft.bodyText =
      (a.note || "") + "\n\nForwarded from " + m.sender + "\n" + m.body;
  }
  return { proposed: draft, hashes: files(draft).map(digest) };
}
function encode(d: Args, google: boolean) {
  const attachments = files(d);
  if (!google)
    return {
      subject: d.subject,
      body: { contentType: "Text", content: d.bodyText },
      ...Object.fromEntries(
        lists.map((k) => [
          k + "Recipients",
          d[k].map((address: string) => ({ emailAddress: { address } })),
        ]),
      ),
      ...(attachments.length
        ? {
            attachments: attachments.map((t) => ({
              "@odata.type": "#microsoft.graph.fileAttachment",
              name: t.name,
              contentBytes: t.data,
            })),
          }
        : {}),
    };
  const boundary = randomUUID();
  const wrap = (v: string) => v.match(/.{1,76}/g)?.join("\r\n") || "";
  const header = (s: string) =>
    "=?UTF-8?B?" + Buffer.from(s).toString("base64") + "?=";
  const raw = [
    ...lists.filter((k) => d[k].length).map((k) => k + ": " + d[k].join(", ")),
    "Subject: " + header(d.subject),
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="' + boundary + '"',
    "",
    "--" + boundary,
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrap(Buffer.from(d.bodyText).toString("base64")),
    ...attachments.flatMap((t) => [
      "--" + boundary,
      "Content-Type: application/octet-stream",
      'Content-Disposition: attachment; filename="' + header(t.name) + '"',
      "Content-Transfer-Encoding: base64",
      "",
      wrap(t.data),
    ]),
    "--" + boundary + "--",
    "",
  ].join("\r\n");
  return { message: { raw: Buffer.from(raw).toString("base64url") } };
}
export async function dispatchRemote(action: Action, a: Args, preview: Args) {
  const google = provider(a.account) === "google";
  const post = (path: string, body: unknown, method = "POST") =>
    api(a.account, path, {
      method,
      redirect: "error",
      body: body == null ? undefined : JSON.stringify(body),
    });
  if (action === "mail.archive" || action === "mail.setRead") {
    const m = message(a),
      archive = action === "mail.archive";
    const path =
      (google ? gmail + "messages/" : graph + "/") +
      encodeURIComponent(m.providerId);
    if (google) {
      const r = await post(
        path + "/modify",
        archive
          ? { removeLabelIds: ["INBOX"] }
          : a.read
            ? { removeLabelIds: ["UNREAD"] }
            : { addLabelIds: ["UNREAD"] },
      );
      if (
        r.id !== m.providerId ||
        !Array.isArray(r.labelIds) ||
        (archive
          ? r.labelIds.includes("INBOX")
          : r.labelIds.includes("UNREAD") === a.read)
      )
        throw Error("Missing receipt");
    } else if (archive) {
      const r = await post(path + "/move", { destinationId: "archive" });
      if (!r.id) throw Error("Missing receipt");
      db.prepare("INSERT OR IGNORE INTO messages VALUES(?,?)").run(
        a.account,
        r.id,
      );
      db.prepare("UPDATE email_messages SET provider_id=? WHERE id=?").run(
        r.id,
        m.id,
      );
    } else {
      const r = await post(path, { isRead: a.read }, "PATCH");
      if (r.id !== m.providerId || r.isRead !== a.read)
        throw Error("Missing receipt");
    }
    if (!archive)
      db.prepare("UPDATE mail_metadata SET is_read=? WHERE message=?").run(
        Number(a.read),
        m.id,
      );
    return archive
      ? { messageId: m.id, archived: true }
      : { messageId: m.id, read: a.read };
  }
  if (action === "mail.sendDraft") {
    const r = await post(
      google ? gmail + "drafts/send" : draftPath(a) + "/send",
      google ? { id: a.draftId } : null,
    );
    if (google && typeof r?.id !== "string")
      throw Error("Missing submission receipt");
    return {
      draftId: a.draftId,
      status: "submitted",
      providerRef: r?.id || null,
    };
  }
  const r = await post(
    draftPath(a),
    encode(preview.proposed, google),
    a.draftId ? (google ? "PUT" : "PATCH") : "POST",
  );
  const id = z.string().min(1).parse(r.id);
  track(a.account, id);
  return { ...preview.proposed, draftId: id, version: digest(r) };
}
