import { digest, revision } from "./harness.js";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { DateTime } from "luxon";
import {
  matchesEvidence,
  operations,
  type Domain,
  type Operation,
} from "./agent-types.js";
import { config } from "./config.js";
import { db } from "./store.js";
import { replyEligible } from "./mail-triage.js";
import type { AgentMail } from "./mail-context.js";

export class ProposalError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}
const fail = (message: string): never => {
  throw new ProposalError(message, 422);
};
export function mappedPaths(json: string) {
  if (!json) return {};
  return z
    .record(
      z.string(),
      z
        .string()
        .refine((path) => isAbsolute(path) && !/^(?:\\\\|\/\/)/.test(path)),
    )
    .parse(JSON.parse(json));
}
export const fileRoots = mappedPaths(config.ALLOWED_FILE_ROOTS);
export const gitPaths = mappedPaths(config.GITHUB_LOCAL_REPOS);
export const githubRepos = new Set(
  config.ALLOWED_GITHUB_REPOS.split(",")
    .map((repo) => repo.trim())
    .filter((repo) => /^[\w.-]+\/[\w.-]+$/.test(repo)),
);
export function pathSegments(path: string) {
  const segments = path.split(/[\\/]/);
  if (
    segments.some(
      (segment) =>
        !/^[\p{L}\p{N}_-][\p{L}\p{N} ._()-]*$/u.test(segment) ||
        /[ .]$/.test(segment) ||
        /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(segment),
    )
  ) {
    fail("Choose a safe relative path");
  }
  if (
    segments.some((segment) =>
      /^(?:node_modules|id_(rsa|ed25519|ecdsa)|authorized_keys)(?:\.|$)/i.test(
        segment,
      ),
    )
  )
    fail("Protected path");
  return segments;
}

export function validateProposal(
  domain: Domain,
  input: unknown,
  mail: AgentMail,
  allowedCitations?: string[],
) {
  if (mail.verification) fail("Verification messages are private");
  const parsed = operations[domain].safeParse(input);
  if (!parsed.success) return fail("Invalid proposal fields");
  const op: Operation = parsed.data;
  if (
    !matchesEvidence(op.evidence, [
      mail.subject,
      mail.body,
      ...mail.attachments.map((a) => a.text),
    ])
  )
    fail("Evidence must appear in the current email or attachment text");
  if (
    allowedCitations &&
    op.citations.some((id) => !allowedCitations.includes(id))
  )
    op.citations = op.citations.filter((id) => allowedCitations.includes(id));

  const checks: {
    evidence_verified: true;
    allowlist_passed: boolean;
    conflicts: string[];
    target_version?: number | string;
    source_revision?: string;
    target_title?: string;
  } = {
    evidence_verified: true,
    source_revision: revision(mail),
    allowlist_passed: true,
    conflicts: [],
  };
  if (domain === "calendar" && ("start" in op || op.action_type === "CANCEL")) {
    if ("target_event_id" in op) {
      const target = db
        .prepare(
          "SELECT updated,title FROM events WHERE id=? AND source='email' AND account=? AND status='confirmed'",
        )
        .get(op.target_event_id, mail.account);
      if (!target)
        fail(
          "This proposal can only change a confirmed assistant event in the same mailbox",
        );
      checks.target_version = Number(target!.updated);
      checks.target_title = String(target!.title);
    }
    if ("start" in op) {
      const start = DateTime.fromISO(op.start, { setZone: true }),
        end = DateTime.fromISO(op.end, { setZone: true });
      if (
        !start.isValid ||
        !end.isValid ||
        end <= start ||
        end.diff(start, "days").days > 7 ||
        +start <
          Math.max(
            Date.parse(mail.receivedAt) - 86400000,
            Date.now() - 86400000,
          )
      )
        fail("Event dates are invalid or in the past");
      if (op.all_day) {
        const localStart = start.setZone("Asia/Kolkata"),
          localEnd = end.setZone("Asia/Kolkata");
        if (
          +localStart !== +localStart.startOf("day") ||
          +localEnd !== +localEnd.startOf("day")
        )
          fail("An all-day event must start and end at local midnight");
      }
      checks.conflicts = db
        .prepare(
          `SELECT id FROM events WHERE status='confirmed' AND start<? AND end>?
        AND (account=? OR account IS NULL) AND id<>? LIMIT 15`,
        )
        .all(
          end.toUTC().toISO()!,
          start.toUTC().toISO()!,
          mail.account,
          "target_event_id" in op ? op.target_event_id : "",
        )
        .map((row) => String(row.id));
    }
  }
  if ("todo_id" in op) {
    const status = op.action_type === "REOPEN" ? "completed" : "open";
    const task = db
      .prepare(
        "SELECT * FROM todos WHERE todo_id=? AND account_email=? AND status=?",
      )
      .get(op.todo_id, mail.account, status);
    if (!task) fail("Choose an eligible task in this mailbox");
    if (
      !mail.id.startsWith("owner:") &&
      db
        .prepare(
          "SELECT 1 FROM todos WHERE account_email=? AND status=? AND lower(title)=lower(?) AND todo_id<>?",
        )
        .get(mail.account, status, task!.title, op.todo_id)
    )
      fail("Ambiguous task");
    checks.target_title = String(task!.title);
    checks.target_version = digest(task);
  }
  if (
    "due_at" in op &&
    op.due_at &&
    !DateTime.fromISO(op.due_at, { setZone: true }).isValid
  )
    fail("The task due date is invalid");
  if (op.action_type === "SAVE_FILE") {
    if (!Object.hasOwn(fileRoots, op.root))
      fail("File root is not allowlisted");
    const leaf = pathSegments(op.relative_path).at(-1)!;
    if (Boolean(op.source_attachment) === Boolean(op.markdown_content?.trim()))
      fail("Choose one attachment or Markdown content");
    if (op.source_attachment) {
      const attachment = mail.attachments.find(
        (item) => item.id === op.source_attachment,
      );
      const ext = leaf.match(/\.[^.]+$/)?.[0]?.toLowerCase();
      if (
        !attachment?.data ||
        !ext ||
        ![
          ".pdf",
          ".txt",
          ".md",
          ".csv",
          ".json",
          ".png",
          ".jpg",
          ".jpeg",
          ".docx",
          ".xlsx",
          ".pptx",
        ].includes(ext) ||
        !attachment.name.toLowerCase().endsWith(ext)
      )
        fail("Attachment is unavailable or its file type is not permitted");
    } else if (!leaf.toLowerCase().endsWith(".md"))
      fail("Notes must use a .md extension");
  }
  if (op.action_type === "CREATE_ISSUE" || op.action_type === "STAGE_COMMIT") {
    if (!githubRepos.has(op.repo)) fail("Repository is not allowlisted");
    if (
      op.action_type === "STAGE_COMMIT" &&
      (!Object.hasOwn(gitPaths, op.repo) ||
        !/^agent\/[a-z0-9][a-z0-9-]{0,62}$/.test(op.branch))
    )
      fail("Use a configured local repository and an agent/ branch");
  }
  if (
    op.action_type === "DRAFT_REPLY" &&
    (!replyEligible(mail) ||
      op.to.toLowerCase() !== mail.sender ||
      /[\r\n]/.test(op.subject) ||
      !matchesEvidence(op.evidence, [mail.body]) ||
      !/\?|\b(?:following up|checking in|reaching out|follow up|connect|let me know|please|would you|could you|can you)\b/i.test(
        op.evidence,
      ))
  )
    fail(
      "Replies require a named individual and evidence of a personal connection or follow-up request",
    );
  return { op, checks };
}
