import { z } from "zod";
import { db, enqueue, saveEvent } from "./store.js";
import { hash } from "./extract.js";
import { domainSchema, type Domain, type Operation } from "./agent-types.js";
import { type AgentMail, type MailAttachment } from "./mail-context.js";
import { ProposalError, validateProposal } from "./policy.js";
import { config } from "./config.js";
import { gitSnapshot } from "./git-proposals.js";
import { type SenderKind } from "./mail-triage.js";

export type Proposal = {
  proposal_id: string;
  source_message_id: string | null;
  owner_turn: string | null;
  account_email: string;
  domain: Domain;
  risk_tier: string;
  action_type: string;
  payload_json: string;
  evidence_quote: string;
  rag_citations_json: string;
  policy_checks_json: string;
  status: string;
  legacy_event_id: string | null;
  execution_ref: string | null;
  execution_error: string | null;
};

export function getProposal(id: string) {
  return db
    .prepare("SELECT * FROM action_proposals WHERE proposal_id=?")
    .get(id) as Proposal | undefined;
}

export function listProposals(
  domain: Domain | undefined,
  status: string | undefined,
) {
  return (
    db
      .prepare(
        `SELECT * FROM action_proposals WHERE (? IS NULL OR domain=?) AND
    (domain<>'reply' OR status IN ('executed','dismissed','execution_uncertain') OR
      json_extract(payload_json,'$.purpose') IN ('personal_connection','personal_follow_up')) AND
    ((? IS NULL AND status IN ('review','edited','approved','executing','execution_uncertain','failed')) OR status=?)
    ORDER BY created_at DESC, proposal_id LIMIT 200`,
      )
      .all(
        domain ?? null,
        domain ?? null,
        status ?? null,
        status ?? null,
      ) as unknown as Proposal[]
  ).map(viewProposal);
}

export function viewProposal(row: Proposal) {
  const { payload_json, rag_citations_json, policy_checks_json, ...info } = row;
  const { git, ...checks } = JSON.parse(policy_checks_json);
  return {
    ...info,
    payload: JSON.parse(payload_json),
    citations: JSON.parse(rag_citations_json),
    checks,
  };
}

export function sourceMail(id: string): AgentMail {
  const row = db.prepare("SELECT * FROM email_messages WHERE id=?").get(id);
  if (!row) throw new ProposalError("The source email is unavailable", 404);
  const identity = db
    .prepare("SELECT * FROM mail_sender_identity WHERE message_id=?")
    .get(id);
  return {
    id,
    account: String(row.account_email),
    providerId: String(row.provider_id),
    thread: String(row.thread_id),
    sender: String(row.sender),
    senderName: String(identity?.sender_name || ""),
    senderKind: (identity?.sender_kind || "unknown") as SenderKind,
    organization: String(identity?.organization || ""),
    verification: row.subject === "Verification notice",
    replyTo: String(row.reply_to),
    subject: String(row.subject),
    receivedAt: String(row.received_at),
    body: String(row.current_turn_text),
    attachments: JSON.parse(String(row.attachments_json)) as MailAttachment[],
  };
}

export function ownerSource(turn: string, account: string): AgentMail {
  const message = db
    .prepare(
      "SELECT body,created FROM chat_messages WHERE turn=? AND role='owner'",
    )
    .get(turn);
  if (!message) throw new ProposalError("Owner turn unavailable");
  return {
    id: "owner:" + turn,
    providerId: "owner:" + turn,
    account,
    thread: turn,
    sender: account,
    senderName: "Owner",
    senderKind: "unknown",
    organization: "",
    replyTo: account,
    verification: false,
    subject: "Owner request",
    receivedAt: new Date(Number(message.created)).toISOString(),
    body: JSON.parse(String(message.body)).text,
    attachments: [],
  };
}
export function proposalSource(row: Proposal) {
  return row.owner_turn
    ? ownerSource(row.owner_turn, row.account_email)
    : sourceMail(row.source_message_id!);
}
export function calendarEvent(
  mail: AgentMail,
  id: string,
  operation: Extract<Operation, { start: string }>,
  status: string,
) {
  return {
    id,
    account: mail.account,
    source: "email",
    source_id: mail.providerId,
    title: operation.title,
    start: new Date(operation.start).toISOString(),
    end: new Date(operation.end).toISOString(),
    status,
    description: [
      operation.location,
      (mail.id.startsWith("owner:")
        ? "Owner request: "
        : "Evidence from email: ") + operation.evidence,
    ]
      .filter(Boolean)
      .join("\n"),
    metadata: JSON.stringify({
      evidence: operation.evidence,
      allDay: operation.all_day,
      location: operation.location,
    }),
  };
}

export function stageProposal(
  mail: AgentMail,
  domain: Domain,
  payload: unknown,
  citations: string[],
  injection: boolean,
) {
  const { op, checks } = validateProposal(domain, payload, mail, citations);
  const { evidence, citations: cited, ...semantics } = op;
  const id = hash(JSON.stringify([mail.id, domain, semantics]));
  if (getProposal(id)) return id;
  let legacyId: string | null = null;
  if (domain === "calendar" && op.action_type === "CREATE" && "start" in op) {
    const event = calendarEvent(mail, id, op, "review");
    const existing = db
      .prepare(
        `SELECT id,status FROM events WHERE source='email' AND account=? AND source_id=?
      AND lower(title)=lower(?) AND start=? AND end=?`,
      )
      .get(mail.account, mail.providerId, event.title, event.start, event.end);
    if (existing && existing.status !== "review") return;
    legacyId = String(existing?.id || id);
    if (
      db
        .prepare("SELECT 1 FROM action_proposals WHERE legacy_event_id=?")
        .get(legacyId)
    )
      return;
    saveEvent({ ...event, id: legacyId });
  }
  db.prepare(
    `INSERT INTO action_proposals
    (proposal_id,source_message_id,account_email,domain,risk_tier,action_type,payload_json,
      evidence_quote,rag_citations_json,policy_checks_json,legacy_event_id,owner_turn)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    mail.id.startsWith("owner:") ? null : mail.id,
    mail.account,
    domain,
    injection || domain === "github" || domain === "local_file"
      ? "high"
      : domain === "reply" || "target_event_id" in op || checks.conflicts.length
        ? "medium"
        : "low",
    op.action_type,
    JSON.stringify(op),
    evidence,
    JSON.stringify(cited),
    JSON.stringify({ ...checks, injection_flag: injection }),
    legacyId,
    mail.id.startsWith("owner:") ? mail.id.slice(6) : null,
  );
  return id;
}

export const decisionSchema = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("approve") }).strict(),
  z.object({ decision: z.literal("dismiss") }).strict(),
  z
    .object({
      decision: z.literal("edit"),
      payload: z.record(z.string(), z.unknown()),
    })
    .strict(),
]);
export const proposalFilters = z.object({
  domain: domainSchema.optional(),
  status: z
    .enum([
      "review",
      "edited",
      "approved",
      "executing",
      "executed",
      "dismissed",
      "failed",
      "execution_uncertain",
    ])
    .optional(),
});
export type Decision = z.infer<typeof decisionSchema>;

export function decideProposal(id: string, decision: Decision) {
  const row = getProposal(id);
  if (!row) throw new ProposalError("Proposal not found", 404);
  if (
    decision.decision === "approve" &&
    ["approved", "executed"].includes(row.status)
  )
    return viewProposal(row);
  if (decision.decision === "dismiss" && row.status === "dismissed")
    return viewProposal(row);
  if (!["review", "edited", "failed"].includes(row.status))
    throw new ProposalError("This proposal is no longer open for review");
  const mail = proposalSource(row);
  const old = JSON.parse(row.payload_json) as Operation;
  const previousChecks = JSON.parse(row.policy_checks_json);
  const candidate =
    decision.decision === "edit"
      ? {
          ...old,
          ...decision.payload,
          action_type: old.action_type,
          evidence: old.evidence,
          citations: old.citations,
        }
      : old;
  let checks = previousChecks;
  let payload = old;
  if (decision.decision !== "dismiss") {
    const validation = validateProposal(row.domain, candidate, mail);
    if (
      previousChecks.source_revision &&
      previousChecks.source_revision !== validation.checks.source_revision
    )
      throw new ProposalError(
        "The source has changed. Review the new request.",
      );
    payload = validation.op;
    checks = {
      ...validation.checks,
      injection_flag: previousChecks.injection_flag,
    };
    if (
      decision.decision === "approve" &&
      previousChecks.target_version !== checks.target_version
    )
      throw new ProposalError(
        "The target changed. Recheck the details and save an edit before approving.",
      );
    if (decision.decision === "approve") {
      if (payload.action_type === "STAGE_COMMIT")
        checks.git = gitSnapshot(payload.repo);
      if (payload.action_type === "CREATE_ISSUE" && !config.AGENT_GITHUB_TOKEN)
        throw new ProposalError(
          "Configure GitHub issue access before approving",
        );
      if (
        payload.action_type === "DRAFT_REPLY" &&
        config.AGENT_REPLY_DRAFTS !== "1"
      )
        throw new ProposalError("Enable provider drafts before approving");
    }
  }
  const status =
    decision.decision === "approve"
      ? "approved"
      : decision.decision === "edit"
        ? "edited"
        : "dismissed";
  db.exec("SAVEPOINT decision");
  try {
    db.prepare(
      "UPDATE action_proposals SET status=?,payload_json=?,policy_checks_json=?,execution_error=NULL,updated_at=CURRENT_TIMESTAMP WHERE proposal_id=?",
    ).run(status, JSON.stringify(payload), JSON.stringify(checks), id);
    if (!row.owner_turn)
      db.prepare(
        "INSERT INTO review_feedback(proposal_id,domain,account_email,decision,email_summary,final_payload_json) VALUES(?,?,?,?,?,?)",
      ).run(
        id,
        row.domain,
        row.account_email,
        status,
        (mail.subject + "\n" + row.evidence_quote).slice(0, 1500),
        status === "dismissed" ? null : JSON.stringify(payload),
      );
    if (status === "dismissed" && row.legacy_event_id)
      db.prepare(
        "UPDATE events SET status='dismissed',updated=? WHERE id=?",
      ).run(Date.now(), row.legacy_event_id);
    if (status === "edited" && row.legacy_event_id && "start" in payload)
      saveEvent(calendarEvent(mail, row.legacy_event_id, payload, "review"));
    if (status === "approved") enqueue("proposal", id);
    if (config.OLLAMA_SERVICE_KEY) enqueue("rag-feedback", row.account_email);
    db.exec("RELEASE decision");
  } catch (error) {
    db.exec("ROLLBACK TO decision; RELEASE decision");
    throw error;
  }
  return viewProposal(getProposal(id)!);
}
