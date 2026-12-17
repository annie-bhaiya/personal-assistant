import { accountProviders } from "./config.js";
import { db } from "./store.js";
import { type Action, validate, registry } from "./chat-registry.js";
import {
  read,
  scoped,
  notices,
  sorter,
  models,
  message,
  type Args,
} from "./chat-reads.js";
import { readDrafts } from "./chat-provider.js";
import { ProposalError, fileRoots, githubRepos } from "./policy.js";
import { collections } from "./documents.js";
import { publicTerms } from "./web-search.js";

const ids: Record<string, string> = {
  eventId: "events",
  target_event_id: "events",
  todo_id: "tasks",
  threadId: "threads",
  messageId: "messages",
  id: "proposals",
  noticeId: "notices",
  draftId: "drafts",
  snapshotId: "snapshot",
  source_attachment: "attachments",
  turnId: "turns",
};
async function choices(
  key: string,
  action: Action,
  a: Args,
  conversation: string,
) {
  const options: { id: string; label: string }[] = [];
  const add = (id: unknown, label: unknown = id) =>
    options.push({ id: String(id), label: String(label) });
  switch (key) {
    case "account":
    case "accounts":
      for (const email of accountProviders.keys()) add(email);
      break;
    case "model":
      add("", "Automatic");
      for (const name of (await models()).available) add(name);
      break;
    case "repo":
      for (const repo of githubRepos) add(repo);
      break;
    case "root":
      for (const name of Object.keys(fileRoots)) add(name);
      break;
    case "collectionIds":
      for (const name of Object.keys(collections())) add(name);
      break;
    case "todo_id":
      for (const r of await read("todo.list", {
        account: a.account,
        status: action === "todo.reopen" ? "completed" : "open",
      }))
        add(r.id, r.title + " · " + r.account);
      break;
    case "id":
      for (const p of await read("review.list", {}))
        if (
          action === "review.detail" ||
          (action === "review.enqueueApproved"
            ? p.status === "approved"
            : ["review", "edited", "failed"].includes(p.status))
        )
          add(
            p.id,
            [
              p.operation,
              p.payload.title || p.payload.subject || p.evidence,
              p.origin.account,
            ].join(" · "),
          );
      break;
    case "noticeId":
      for (const n of notices())
        add(n.noticeId, n.organization + " · " + String(n.receivedAt));
      break;
    case "eventId":
    case "target_event_id":
      for (const r of db
        .prepare(
          "SELECT * FROM events WHERE status IN ('confirmed','review') ORDER BY start DESC",
        )
        .all()) {
        if (
          (r.account && !accountProviders.has(String(r.account))) ||
          (a.account && a.account !== r.account)
        )
          continue;
        if (
          key === "target_event_id"
            ? r.source !== "email" || r.status !== "confirmed"
            : action !== "calendar.detail" && r.status !== "review"
        )
          continue;
        add(r.id, [r.title, r.start, r.account].join(" · "));
      }
      break;
    case "messageId":
    case "threadId":
      if (action.startsWith("sorter.")) {
        for (const t of sorter())
          add(t.id, [t.subject, t.sender, t.account].join(" · "));
        break;
      }
      for (const t of db
        .prepare(
          "SELECT id,thread_id,subject,sender,account_email,received_at FROM email_messages WHERE subject<>'Verification notice' ORDER BY received_at DESC",
        )
        .all()) {
        if (
          !accountProviders.has(String(t.account_email)) ||
          (a.account && t.account_email !== a.account)
        )
          continue;
        add(
          key === "messageId" ? t.id : t.thread_id,
          [t.subject, t.sender, t.account_email, t.received_at].join(" · "),
        );
      }
      break;
    case "draftId":
      if (a.account)
        for (const d of (await readDrafts("mail.listDrafts", a)) as Args[])
          add(d.draftId, d.subject + " · " + d.updatedAt);
      break;
    case "source_attachment":
      if (a.account && a.messageId)
        for (const t of message(a).attachments) if (t.data) add(t.id, t.name);
      break;
    case "turnId":
      for (const r of db
        .prepare(
          "SELECT turn,body FROM chat_messages WHERE conversation=? AND role='owner' AND turn IN(SELECT id FROM runs WHERE state IN ('preview','clarify'))",
        )
        .all(conversation))
        add(r.turn, JSON.parse(String(r.body)).text);
      break;
  }
  return options;
}
export function refer(action: Action, a: Args, result: Args, ordinal?: number) {
  const data = result.data || {};
  let rows = Array.isArray(data)
    ? data
    : data.events || data.items || data.messages || [data];
  if (action.startsWith("calendar."))
    rows = rows.filter((e: Args) => e.source !== "meal");
  if (!ordinal && rows.length !== 1) return;
  const r = rows[(ordinal || 1) - 1];
  if (!r) return;
  if (
    action.startsWith("mail.") &&
    result.action === "mail.addresses" &&
    r.address
  ) {
    if (rows.length === 1 || ordinal) a.to = [r.address];
  }
  const bindings: Args = {
    account: r.account || result.args?.account,
    messageId: r.messageId || r.id,
    threadId: r.threadId,
    todo_id: r.id,
    eventId: r.id,
    target_event_id: r.id,
    noticeId: r.noticeId,
    id: r.id,
    draftId: r.draftId,
    snapshotId: data.snapshotId,
  };
  for (const key of Object.keys(
    registry.find((t) => t.action === action)!.inputs.properties || {},
  ))
    if (bindings[key] && a[key] == null) a[key] = bindings[key];
}
export async function resolveInputs(
  action: Action,
  a: Args,
  conversation: string,
  explicit: boolean,
  preparingSend = false,
) {
  const meta = registry.find((t) => t.action === action)!;
  if (
    meta.inputs.required?.includes("account") &&
    !a.account &&
    accountProviders.size === 1
  )
    a.account = [...accountProviders.keys()][0];
  if (
    !explicit &&
    a.account &&
    !accountProviders.has(a.account) &&
    meta.inputs.required?.includes("account")
  )
    delete a.account;
  if (a.account) scoped(a.account);
  if (Array.isArray(a.accounts)) a.accounts.forEach(scoped);
  if (
    action === "search.web" &&
    (!explicit || !a.query || !publicTerms(a.query))
  )
    delete a.query;
  if (action === "mail.find" || action === "mail.count") {
    if (!explicit) delete a.wholeMailbox;
    if (!Object.keys(a.filters || {}).length) {
      if (a.wholeMailbox) a.filters = {};
      else delete a.filters;
    }
  }
  if (action === "sorter.trashAll" && !a.snapshotId)
    throw new ProposalError(
      "List the Mail sorter first and select that snapshot.",
    );
  if (action === "mail.sendDraft" && a.account && a.draftId && !explicit) {
    // Natural-language send always requires selecting a tracked draft, unless
    // identity was established by the preceding step.
    if (
      !db
        .prepare(
          "SELECT 1 FROM tracked_drafts WHERE id=? AND account=? AND state='draft'",
        )
        .get(a.draftId, a.account)
    )
      delete a.draftId;
  }
  const result = validate(action, a, preparingSend);
  if (!result.success) {
    const fields = [
      ...new Set(result.error.issues.map((i) => String(i.path[0] || ""))),
    ];
    if (fields.includes(""))
      throw new ProposalError(
        "Unsupported fields. Choose a registered tool and check the filters.",
      );
    const options: Record<string, unknown> = {};
    if (a.account && action.startsWith("mail.")) {
      for (const k of ["to", "cc", "bcc"]) {
        const v = Array.isArray(a[k]) ? a[k] : [a[k]];
        if (v.length !== 1 || typeof v[0] !== "string" || v[0].includes("@"))
          continue;
        const matches = await read("mail.addresses", {
          account: a.account,
          name: v[0],
        });
        if (matches.length)
          options[k] = matches.map((t: Args) => ({
            id: t.address,
            label: [t.displayName, t.address].join(" · "),
          }));
      }
    }
    if (meta.inputs.properties?.attachments) {
      const list = [];
      for (const r of db
        .prepare(
          "SELECT id,subject,account_email,attachments_json FROM email_messages WHERE subject<>'Verification notice' AND attachments_json<>'[]' ORDER BY received_at DESC",
        )
        .all()) {
        if (
          !accountProviders.has(String(r.account_email)) ||
          (a.account && a.account !== r.account_email) ||
          (a.messageId && a.messageId !== r.id)
        )
          continue;
        for (const file of JSON.parse(String(r.attachments_json)))
          if (file.data)
            list.push({
              id: JSON.stringify({
                messageId: r.id,
                attachmentId: file.id,
                name: file.name,
              }),
              label: [file.name, r.subject, r.account_email].join(" · "),
            });
      }
      options.attachments = list;
    }
    if (meta.inputs.properties?.collectionIds)
      options.collectionIds = await choices(
        "collectionIds",
        action,
        a,
        conversation,
      );
    if (meta.inputs.properties?.documentIds)
      options.documentIds = db
        .prepare(
          "SELECT id,path label FROM documents WHERE status='ready' AND collection IN (SELECT value FROM json_each(?))",
        )
        .all(JSON.stringify(Object.keys(collections())));
    for (const field of fields) {
      if (
        (field === "draftId" && !a.account) ||
        (field === "source_attachment" && !a.messageId)
      )
        continue;
      const list = await choices(field, action, a, conversation);
      if (list.length) options[field] = list;
      else if (
        ids[field] ||
        ["account", "accounts", "repo", "root"].includes(field)
      )
        throw new ProposalError(
          "No eligible choices for " +
            field +
            ". Check the source or Connections.",
        );
    }
    return {
      fields: fields.filter((k) => !ids[k] || options[k]),
      choices: options,
      args: a,
      dialog: meta.dialog,
      message: result.error.issues.some(
        (i) => i.path[0] && Object.hasOwn(a, i.path[0]),
      )
        ? "Check the highlighted fields."
        : "Complete the missing fields.",
    };
  }
  Object.assign(a, result.data);
  return null;
}
