import { track, grant } from "./chat-provider.js";
import { lstat, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { config } from "./config.js";
import {
  db,
  account,
  enqueueCalendarPublish,
  saveEvent,
  unseal,
} from "./store.js";
import {
  api,
  ApiError,
  provider,
  ReconnectRequiredError,
} from "./providers.js";
import { getProposal, proposalSource, calendarEvent } from "./proposals.js";
import {
  fileRoots,
  pathSegments,
  ProposalError,
  validateProposal,
} from "./policy.js";
import { stageCommit } from "./git-proposals.js";
import type { AgentMail } from "./mail-context.js";
import type { Operation } from "./agent-types.js";

async function saveFile(
  op: Extract<Operation, { action_type: "SAVE_FILE" }>,
  mail: AgentMail,
) {
  const root = await realpath(fileRoots[op.root]);
  const target = join(root, ...pathSegments(op.relative_path));
  const parent = await realpath(dirname(target));
  const rel = relative(root, parent);
  if (
    isAbsolute(rel) ||
    rel === ".." ||
    rel.startsWith(".." + sep) ||
    parent !== dirname(target)
  )
    throw new ProposalError(
      "Destination escapes the allowlisted folder or uses a link",
    );
  const item = mail.attachments.find(
    (entry) => entry.id === op.source_attachment,
  );
  const content = item?.data
    ? Buffer.from(unseal(item.data), "base64")
    : Buffer.from(op.markdown_content!, "utf8");
  try {
    await writeFile(target, content, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (
      !(await lstat(target)).isFile() ||
      !content.equals(await readFile(target))
    )
      throw new ProposalError("Destination already exists");
  }
  return op.root + "/" + op.relative_path;
}

async function createIssue(
  op: Extract<Operation, { action_type: "CREATE_ISSUE" }>,
  id: string,
) {
  if (!config.AGENT_GITHUB_TOKEN)
    throw new ProposalError("GitHub issue creation is not configured");
  const repo = op.repo.split("/").map(encodeURIComponent).join("/");
  const response = await fetch(
    "https://api.github.com/repos/" + repo + "/issues",
    {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: {
        Authorization: "Bearer " + config.AGENT_GITHUB_TOKEN,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "User-Agent": "local-personal-assistant",
      },
      body: JSON.stringify({
        title: op.title,
        body: op.summary + "\n\n<!-- assistant-proposal:" + id + " -->",
      }),
    },
  );
  if (!response.ok) throw new ApiError(response.status);
  const value = await response.json();
  if (typeof value.number !== "number")
    throw new Error("Issue receipt missing");
  return op.repo + "#" + value.number;
}

async function createDraft(
  op: Extract<Operation, { action_type: "DRAFT_REPLY" }>,
  mail: AgentMail,
  id: string,
) {
  if (config.AGENT_REPLY_DRAFTS !== "1")
    throw new ProposalError("Provider drafts are not configured");
  if (provider(mail.account) === "microsoft") {
    const response = await api(
      mail.account,
      "/v1.0/me/messages/" +
        encodeURIComponent(mail.providerId) +
        "/createReply",
      {
        method: "POST",
        redirect: "error",
        body: JSON.stringify({
          message: {
            toRecipients: [{ emailAddress: { address: op.to } }],
            subject: op.subject,
            body: { contentType: "Text", content: op.body_markdown },
          },
        }),
      },
    );
    if (typeof response?.id !== "string")
      throw new Error("Draft receipt missing");
    return response.id;
  }
  const original = await api(
    mail.account,
    "/gmail/v1/users/me/messages/" +
      encodeURIComponent(mail.providerId) +
      "?format=minimal",
  );
  const headerId = db
    .prepare("SELECT rfc_message_id FROM email_messages WHERE id=?")
    .get(mail.id)?.rfc_message_id;
  const messageId =
    typeof headerId === "string" && /^<[^\s<>]{1,250}>$/.test(headerId)
      ? headerId
      : null;
  const sourceSubject = mail.subject
    .replace(/^(?:re:\s*)+/i, "")
    .trim()
    .toLowerCase();
  const replySubject = op.subject
    .replace(/^(?:re:\s*)+/i, "")
    .trim()
    .toLowerCase();
  const mime = [
    "To: " + op.to,
    "Subject: =?UTF-8?B?" + Buffer.from(op.subject).toString("base64") + "?=",
    "Message-ID: <assistant-" + id + "@local.invalid>",
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    ...(messageId
      ? ["In-Reply-To: " + messageId, "References: " + messageId]
      : []),
    "",
    Buffer.from(op.body_markdown)
      .toString("base64")
      .match(/.{1,76}/g)
      ?.join("\r\n") || "",
  ].join("\r\n");
  const response = await api(mail.account, "/gmail/v1/users/me/drafts", {
    method: "POST",
    redirect: "error",
    body: JSON.stringify({
      message: {
        raw: Buffer.from(mime).toString("base64url"),
        ...(messageId && original.threadId && sourceSubject === replySubject
          ? { threadId: original.threadId }
          : {}),
      },
    }),
  });
  if (typeof response?.id !== "string")
    throw new Error("Draft receipt missing");
  return response.id;
}

export function isExternal(action: string) {
  return action === "CREATE_ISSUE" || action === "DRAFT_REPLY";
}
export function recoverExecutions() {
  db.prepare(
    `UPDATE action_proposals SET status='execution_uncertain',
    execution_error='The remote result is unknown. Check the provider before taking further action.'
    WHERE status='executing' AND action_type IN ('CREATE_ISSUE','DRAFT_REPLY')`,
  ).run();
  db.prepare(
    "UPDATE action_proposals SET status='approved' WHERE status='executing'",
  ).run();
}

export async function runProposal(id: string) {
  const row = getProposal(id);
  if (!row || row.status !== "approved") return;
  db.prepare(
    "UPDATE action_proposals SET status='executing' WHERE proposal_id=?",
  ).run(id);
  const finish = (
    status: string,
    ref: string | null,
    error: string | null = null,
  ) =>
    db
      .prepare(
        "UPDATE action_proposals SET status=?,execution_ref=?,execution_error=?,updated_at=CURRENT_TIMESTAMP WHERE proposal_id=?",
      )
      .run(status, ref, error, id);
  let remoteStarted = false;
  try {
    const mail = proposalSource(row);
    const { op, checks } = validateProposal(
      row.domain,
      JSON.parse(row.payload_json),
      mail,
    );
    const approved = JSON.parse(row.policy_checks_json);
    if (
      (approved.source_revision &&
        checks.source_revision !== approved.source_revision) ||
      checks.target_version !== approved.target_version
    )
      throw new ProposalError("The target changed after approval");
    switch (op.action_type) {
      case "SAVE_FILE":
        finish("executed", await saveFile(op, mail));
        return;
      case "STAGE_COMMIT":
        finish(
          "executed",
          stageCommit(op.repo, op.branch, op.summary, id, approved.git),
        );
        return;
      case "CREATE_ISSUE":
        remoteStarted = true;
        finish("executed", await createIssue(op, id));
        return;
      case "DRAFT_REPLY":
        if (account(mail.account)?.reconnect_required)
          throw new ReconnectRequiredError();
        grant(mail.account);
        remoteStarted = true;
        const draftId = await createDraft(op, mail, id);
        track(mail.account, draftId);
        finish("executed", draftId);
        return;
    }
    db.exec("BEGIN");
    try {
      let ref = id;
      if (row.domain === "calendar") {
        ref =
          "target_event_id" in op
            ? op.target_event_id
            : row.legacy_event_id || id;
        if (op.action_type === "CANCEL")
          db.prepare(
            "UPDATE events SET status='cancelled',updated=? WHERE id=?",
          ).run(Date.now(), ref);
        else if ("start" in op) {
          const event = calendarEvent(mail, ref, op, "confirmed");
          if (op.action_type === "UPDATE") {
            db.prepare(
              "UPDATE events SET title=?,start=?,end=?,description=?,metadata=?,updated=? WHERE id=?",
            ).run(
              event.title,
              event.start,
              event.end,
              event.description,
              event.metadata,
              Date.now(),
              ref,
            );
          } else saveEvent(event);
        }
        enqueueCalendarPublish();
      } else if (op.action_type === "UPDATE_TASK") {
        ref = op.todo_id;
        db.prepare(
          "UPDATE todos SET title=?,due_at=?,priority=?,project_tag=?,updated_at=CURRENT_TIMESTAMP WHERE todo_id=?",
        ).run(op.title, op.due_at, op.priority, op.project_tag, ref);
      } else if (op.action_type === "COMPLETE" || op.action_type === "REOPEN") {
        ref = op.todo_id;
        db.prepare(
          "UPDATE todos SET status=?,updated_at=CURRENT_TIMESTAMP WHERE todo_id=?",
        ).run(op.action_type === "COMPLETE" ? "completed" : "open", ref);
      } else if ("priority" in op) {
        db.prepare(
          "INSERT OR IGNORE INTO todos(todo_id,account_email,title,due_at,priority,project_tag) VALUES(?,?,?,?,?,?)",
        ).run(
          ref,
          mail.account,
          op.title,
          op.due_at,
          op.priority,
          op.project_tag,
        );
      }
      finish("executed", ref);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } catch (error) {
    if (error instanceof ReconnectRequiredError) {
      finish("approved", null, "Waiting for mailbox consent.");
      throw error;
    }
    const rejected =
      error instanceof ProposalError ||
      (error instanceof ApiError &&
        [400, 401, 403, 404, 422].includes(error.status));
    const uncertain = remoteStarted && !rejected;
    finish(
      uncertain ? "execution_uncertain" : "failed",
      null,
      uncertain
        ? "The remote result is unknown. Check the provider before taking further action."
        : error instanceof ProposalError || error instanceof ApiError
          ? error.message
          : "The approved action could not be completed.",
    );
  }
}
