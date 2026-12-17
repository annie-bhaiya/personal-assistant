import { db, enqueue, enqueueCalendarPublish, setSetting } from "./store.js";
import { generationModelSetting } from "./agent-client.js";
import { config, accountProviders } from "./config.js";
import { gitSnapshot } from "./git-proposals.js";
import { validateProposal, ProposalError } from "./policy.js";
import {
  decideProposal,
  ownerSource,
  proposalSource,
  stageProposal,
} from "./proposals.js";
import {
  card,
  connections,
  eventRow,
  message,
  notices,
  proposal,
  requireRecord,
  snapshotItems,
  sorter,
  models,
  type Args,
} from "./chat-reads.js";
import type { Action } from "./chat-registry.js";
import type { Domain } from "./agent-types.js";
import { schedule } from "./sync.js";

function prepare(action: Action, a: Args, turn: string, commit: boolean) {
  const { account, messageId, evidence, ...fields } = a;
  const source = messageId ? message(a) : ownerSource(turn, account);
  const quote = messageId ? evidence : source.body.slice(0, 1000);
  if (
    ![
      source.subject,
      source.body,
      ...source.attachments.map((x) => x.text),
    ].some((t) => t.includes(quote))
  )
    throw new ProposalError("Select an exact quote from the source");
  let domain: Domain, operation: Args, current: Args | undefined;
  if (action.startsWith("calendar.")) {
    domain = "calendar";
    if (action === "calendar.create")
      operation = { action_type: "CREATE", location: null, ...fields };
    else {
      const e = eventRow(a.target_event_id);
      const meta = JSON.parse(String(e.metadata));
      current = {
        title: e.title,
        start: e.start,
        end: e.end,
        all_day: !!meta.allDay,
        location: meta.location || null,
      };
      operation =
        action === "calendar.cancel"
          ? { action_type: "CANCEL", target_event_id: e.id }
          : {
              action_type: "UPDATE",
              target_event_id: e.id,
              ...current,
              ...a.changes,
            };
    }
  } else if (action.startsWith("todo.")) {
    domain = "todo";
    if (action === "todo.create")
      operation = {
        action_type: "CREATE",
        priority: "medium",
        project_tag: null,
        due_at: null,
        ...fields,
      };
    else {
      current = requireRecord(
        db
          .prepare(
            "SELECT title,due_at,priority,project_tag FROM todos WHERE todo_id=? AND account_email=?",
          )
          .get(a.todo_id, account),
      );
      operation =
        action === "todo.update"
          ? {
              action_type: "UPDATE_TASK",
              todo_id: a.todo_id,
              ...current,
              ...a.changes,
            }
          : {
              action_type: action === "todo.complete" ? "COMPLETE" : "REOPEN",
              todo_id: a.todo_id,
            };
    }
  } else if (action === "reply.draft") {
    domain = "reply";
    operation = { action_type: "DRAFT_REPLY", to: source.sender, ...fields };
  } else if (action.startsWith("files.")) {
    domain = "local_file";
    operation = {
      action_type: "SAVE_FILE",
      source_attachment: null,
      markdown_content: null,
      ...fields,
    };
  } else {
    domain = "github";
    operation = {
      action_type:
        action === "github.createIssue" ? "CREATE_ISSUE" : "STAGE_COMMIT",
      ...fields,
    };
  }
  const { op, checks } = validateProposal(
    domain,
    { ...operation, evidence: quote, citations: [] },
    source,
    [],
  );
  const git = op.action_type === "STAGE_COMMIT" ? gitSnapshot(op.repo) : null;
  if (!commit)
    return {
      account,
      current,
      proposed: op,
      checks,
      attachment: source.attachments.find((t) => t.id === a.source_attachment)
        ?.name,
      staged: git && { tree: git.tree, parent: git.parent, paths: git.paths },
    };
  const id = requireRecord(
    stageProposal(source, domain, op, [], false),
    "Already reviewed",
  );
  return card(proposal(id));
}
function review(action: Action, a: Args, commit: boolean): any {
  const row = proposal(a.id),
    before = card(row);
  if (action === "review.enqueueApproved") {
    if (row.status !== "approved")
      throw new ProposalError("Only approved proposals can execute");
    if (commit) enqueue("proposal", a.id);
    return commit ? { id: a.id, status: "approved", queued: true } : before;
  }
  if (!["review", "edited", "failed"].includes(row.status))
    throw new ProposalError("This proposal is no longer pending");
  const edit = action === "review.edit";
  if (
    edit &&
    Object.keys(a.changes).some(
      (k) =>
        !Object.hasOwn(before.payload, k) ||
        [
          "evidence",
          "citations",
          "action_type",
          "todo_id",
          "target_event_id",
          "to",
        ].includes(k),
    )
  )
    throw new ProposalError(
      "Edit only the original operation's editable fields",
    );
  const payload = { ...before.payload, ...a.changes };
  if (!commit) {
    const validated =
      action === "review.dismiss"
        ? null
        : validateProposal(row.domain, payload, proposalSource(row));
    const git =
      validated?.op.action_type === "STAGE_COMMIT"
        ? gitSnapshot(validated.op.repo)
        : null;
    return {
      before,
      proposed: edit ? payload : undefined,
      checks: validated?.checks,
      staged: git && { tree: git.tree, parent: git.parent, paths: git.paths },
    };
  }
  decideProposal(
    a.id,
    edit
      ? { decision: "edit", payload }
      : { decision: action === "review.dismiss" ? "dismiss" : "approve" },
  );
  const updated = card(proposal(a.id));
  return action === "review.approve"
    ? { proposal: updated, queued: true }
    : updated;
}
export function localWrite(
  action: Action,
  a: Args,
  turn: string,
  commit = false,
): any {
  if (action.startsWith("review.")) return review(action, a, commit);
  switch (action) {
    case "calendar.confirm":
    case "calendar.dismiss": {
      const e = eventRow(a.eventId),
        yes = action === "calendar.confirm";
      if (
        e.status !== "review" ||
        !["invitation", "email"].includes(String(e.source)) ||
        (yes && JSON.parse(String(e.metadata)).recurring)
      )
        throw new ProposalError("This event is not eligible for that decision");
      const p = db
        .prepare(
          "SELECT proposal_id id FROM action_proposals WHERE legacy_event_id=?",
        )
        .get(a.eventId);
      const linked =
        p && review(yes ? "review.approve" : "review.dismiss", p, commit);
      if (!commit)
        return {
          event: e,
          linked,
          target: config.GOOGLE_TARGET_ACCOUNT,
          conflicts: db
            .prepare(
              "SELECT id,title,start,end FROM events WHERE status='confirmed' AND start<? AND end>? AND (account=? OR account IS NULL)",
            )
            .all(e.end, e.start, e.account),
        };
      if (!p) {
        db.prepare("UPDATE events SET status=?,updated=? WHERE id=?").run(
          yes ? "confirmed" : "dismissed",
          Date.now(),
          a.eventId,
        );
        enqueueCalendarPublish();
      }
      return {
        eventId: e.id,
        status: yes ? (p ? "approved" : "confirmed") : "dismissed",
        proposalId: p?.id,
        publication: yes
          ? p
            ? "awaiting_execution"
            : config.GOOGLE_TARGET_ACCOUNT
              ? "queued"
              : "not_configured"
          : undefined,
      };
    }
    case "sorter.keep":
    case "sorter.trash":
    case "sorter.trashAll": {
      const bulk = action === "sorter.trashAll",
        keep = action === "sorter.keep";
      const items: Args[] = bulk
        ? snapshotItems(a.snapshotId, "sorter")
        : [requireRecord(sorter().find((r) => r.id === a.messageId))];
      if (items.some((t) => !accountProviders.has(t.account)))
        throw new ProposalError("Mailbox unavailable");
      if (!commit)
        return {
          items,
          count: items.length,
          mailboxes: [...new Set(items.map((t) => t.account))],
        };
      let queued = 0;
      for (const item of items) {
        const changed = db
          .prepare(
            "UPDATE mail_sort SET status=? WHERE message_id=? AND status IN ('review','needs_access')",
          )
          .run(keep ? "kept" : "pending", item.id);
        if (changed.changes && !keep) {
          enqueue("sort-trash", item.id);
          queued++;
        }
      }
      return bulk
        ? { requested: items.length, queued, skipped: items.length - queued }
        : { messageId: a.messageId, status: keep ? "kept" : "queued" };
    }
    case "verification.copy":
    case "verification.open": {
      const n = requireRecord(
        notices().find((n) => n.noticeId === a.noticeId),
        "Notice expired",
      );
      if (action === "verification.copy" ? !n.hasCode : !n.hasLink)
        throw new ProposalError("Private field unavailable");
      return n;
    }
    case "connections.authorize":
      return {
        ...requireRecord(connections().find((c) => c.account === a.account)),
        state: "awaiting_consent",
      };
    case "sync.rescan":
    case "sync.now": {
      if (!commit)
        return {
          accounts: connections().filter((c) => c.connected),
          days: action === "sync.rescan" ? config.INITIAL_SYNC_DAYS : undefined,
        };
      if (action === "sync.now") schedule({ immediately: true });
      else enqueue("rescan-text", "");
      return { queued: true };
    }
    case "ollama.select":
      if (commit) setSetting(generationModelSetting, a.model ?? "");
      return { preferred: a.model };
    case "calendar.create":
    case "calendar.update":
    case "calendar.cancel":
    case "todo.create":
    case "todo.update":
    case "todo.complete":
    case "todo.reopen":
    case "reply.draft":
    case "files.saveNote":
    case "files.saveAttachment":
    case "github.commitStaged":
    case "github.createIssue":
      return prepare(action, a, turn, commit);
    default:
      throw new ProposalError("Unsupported operation");
  }
}
export async function checkModel(action: Action, a: Args) {
  if (
    action === "ollama.select" &&
    a.model &&
    !(await models()).available.includes(a.model)
  )
    throw new ProposalError("Choose an installed model");
  if (action === "sync.rescan" && (await models()).readiness !== "ready")
    throw new ProposalError("Start the local extractor before rescanning");
}
