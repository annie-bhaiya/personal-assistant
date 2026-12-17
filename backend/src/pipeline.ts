import { DateTime } from "luxon";
import { agentRequest, generationModelSetting } from "./agent-client.js";
import {
  routerSchema,
  specialistSchema,
  type AgentInput,
  type Domain,
} from "./agent-types.js";
import { retrieve, liveContext, indexLexical } from "./rag.js";
import { profileFor } from "./personal-context.js";
import { stageProposal, sourceMail } from "./proposals.js";
import { ProposalError, fileRoots, githubRepos } from "./policy.js";
import type { AgentMail } from "./mail-context.js";
import { db, enqueue, setting, seal, unseal } from "./store.js";
import { workspaceContext } from "./workspace-context.js";
import { hasAccountAction, replyEligible } from "./mail-triage.js";
import { storeAccountActions } from "./organization-mail.js";
import { atomic, beginStep, endStep, digest, revision } from "./harness.js";

const active = new Map<string, Promise<void>>();
export async function processAgentMail(mail: AgentMail) {
  if (mail.verification) return;
  const rev = revision(mail),
    version =
      "mail-2:" +
      (setting(generationModelSetting) || "auto") +
      ":" +
      (process.env.MAIL_PIPELINE_VERSION || "1") +
      ":" +
      (setting("mail:rescan") || "0");
  const id = digest([mail.account, mail.id, rev, version]);
  if (active.has(id)) return active.get(id);
  const job = analyze(mail, id, rev, version).finally(() => active.delete(id));
  active.set(id, job);
  return job;
}
async function analyze(
  mail: AgentMail,
  id: string,
  rev: string,
  version: string,
) {
  const signal = AbortSignal.timeout(150000);
  const sender = {
    kind: mail.senderKind,
    name: mail.senderName,
    address: mail.sender,
    organization: mail.organization,
  };
  const common: Omit<AgentInput, "stage" | "context"> = {
    now: DateTime.now().setZone("Asia/Kolkata").toISO()!,
    receivedAt: mail.receivedAt,
    profile: profileFor(mail.account).map((line) =>
      line.replace(/\b(?:github|linkedin)\b/gi, "online platform"),
    ),
    email: {
      subject: mail.subject,
      body: mail.body,
      attachments: mail.attachments.map(({ id, name, text }) => ({
        id,
        name,
        text: text.slice(0, 1500),
      })),
    },
  };
  db.prepare(
    "INSERT OR IGNORE INTO runs VALUES(?,'mail',?,?,?,'running',NULL,?)",
  ).run(id, digest(mail.account), rev, version, Date.now());
  const run = db.prepare("SELECT state,plan FROM runs WHERE id=?").get(id)!;
  if (["done", "superseded", "exhausted"].includes(String(run.state))) return;
  indexLexical(mail);
  enqueue("rag-feedback", mail.account);
  const state = (value: string) =>
    db.prepare("UPDATE runs SET state=? WHERE id=?").run(value, id);
  function failure(stage: string, attempt: number, error: unknown) {
    endStep(
      id,
      stage,
      attempt >= 3 ? "exhausted" : "retry",
      [],
      error instanceof Error && error.name === "ZodError"
        ? "invalid_output"
        : signal.aborted
          ? "deadline"
          : "model_unavailable",
    );
  }
  let plan: { domains: Domain[]; queries: string[]; injection: boolean };
  if (run.plan) plan = unseal(String(run.plan));
  else {
    const n = beginStep(id, "router");
    if (!n) return;
    try {
      const routed = routerSchema.parse(
        await agentRequest(
          "/agent",
          { ...common, stage: "router", context: { sender } },
          signal,
        ),
      );
      const accountAction =
        mail.senderKind === "organization" &&
        !!mail.organization &&
        hasAccountAction(mail.subject, mail.body);
      const domains = [
        ...new Set([
          ...routed.actions,
          ...(accountAction ? ["account_action" as const] : []),
        ]),
      ].filter(
        (d) =>
          !process.env.MAIL_DISABLED_DOMAINS?.split(",").includes(d) &&
          d !== "otp" &&
          (d !== "account_action" || accountAction) &&
          (d !== "reply" ||
            (!routed.injection_suspected && replyEligible(mail))) &&
          (d !== "github" || githubRepos.size) &&
          (d !== "local_file" || Object.keys(fileRoots).length),
      );
      plan = {
        domains,
        queries: routed.retrieval_queries.length
          ? routed.retrieval_queries
          : [mail.subject || mail.body.slice(0, 150)].filter(Boolean),
        injection: routed.injection_suspected,
      };
      atomic(() => {
        db.prepare("UPDATE runs SET plan=? WHERE id=?").run(seal(plan), id);
        endStep(id, "router", "done", domains);
      });
    } catch (e) {
      failure("router", n, e);
      state(n >= 3 ? "exhausted" : "retry");
      if (n < 3) throw Error("Mail routing will retry");
      return;
    }
  }
  const pending = plan.domains.filter(
    (d) =>
      !db
        .prepare(
          "SELECT 1 FROM run_steps WHERE run=? AND stage=? AND status IN ('done','rejected','exhausted')",
        )
        .get(id, d),
  );
  if (pending.length) {
    const memory = await retrieve(mail, plan.queries, signal);
    async function specialist(domain: Domain) {
      const attempt = beginStep(id, domain);
      if (!attempt) return;
      try {
        const context = {
          ...liveContext(mail, domain, memory),
          ...workspaceContext(domain),
          sender,
        };
        const output = specialistSchema(domain).parse(
          await agentRequest(
            "/agent",
            { ...common, stage: domain, context },
            signal,
          ),
        );
        atomic(() => {
          if (
            revision(sourceMail(mail.id)) !== rev ||
            db
              .prepare(
                "SELECT 1 FROM mail_sort WHERE message_id=? AND status IN ('pending','gone','trashed')",
              )
              .get(mail.id)
          ) {
            endStep(id, domain, "rejected", [], "superseded");
            return;
          }
          let rejected = 0,
            staged = 0;
          for (const op of output.operations) {
            try {
              if (op.citations.some((c) => !context.citations.includes(c)))
                throw new ProposalError("Citation unavailable");
              if (
                ![
                  mail.body,
                  mail.subject,
                  ...mail.attachments.map((a) => a.text),
                ].some((t) => t.includes(op.evidence))
              )
                throw new ProposalError("Quote missing");
              if (
                "todo_id" in op &&
                (op.action_type !== "COMPLETE" ||
                  !context.todos.some((t) => t.id === op.todo_id))
              )
                throw new ProposalError("Task unavailable");
              if (
                "target_event_id" in op &&
                !context.calendar.some(
                  (t) => t.editable && t.id === op.target_event_id,
                )
              )
                throw new ProposalError("Event unavailable");
              if (domain === "account_action") storeAccountActions(mail, [op]);
              else
                stageProposal(
                  mail,
                  domain,
                  op,
                  context.citations,
                  plan.injection,
                );
              staged++;
            } catch (e) {
              if (!(e instanceof ProposalError)) throw e;
              rejected++;
            }
          }
          endStep(
            id,
            domain,
            rejected && !staged ? "rejected" : "done",
            context.citations.map((c) => digest(c)),
            rejected ? "policy_rejection" : staged ? "staged" : "empty",
          );
        });
      } catch (e) {
        failure(domain, attempt, e);
      }
    }
    for (let i = 0; i < pending.length; i += 2)
      await Promise.all(pending.slice(i, i + 2).map(specialist));
  }
  const failed = db
    .prepare(
      "SELECT status FROM run_steps WHERE run=? AND status IN ('retry','exhausted') ORDER BY status DESC",
    )
    .get(id);
  state(String(failed?.status || "done"));
  if (failed?.status === "retry") throw Error("Mail specialists will retry");
}
