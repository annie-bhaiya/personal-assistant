import { DateTime } from "luxon";
import { agentRequest } from "./agent-client.js";
import {
  routerSchema,
  specialistSchema,
  type AgentInput,
} from "./agent-types.js";
import { indexEmbeddings, retrieve, liveContext } from "./rag.js";
import { profileFor } from "./personal-context.js";
import { stageProposal } from "./proposals.js";
import { ProposalError, fileRoots, githubRepos } from "./policy.js";
import type { AgentMail } from "./mail-context.js";
import { db } from "./store.js";
import { workspaceContext } from "./workspace-context.js";
import { hasAccountAction, replyEligible } from "./mail-triage.js";
import { storeAccountActions } from "./organization-mail.js";

export async function processAgentMail(mail: AgentMail) {
  if (mail.verification) return;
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
        text,
      })),
    },
  };
  const routed = routerSchema.parse(
    await agentRequest("/agent", {
      ...common,
      stage: "router",
      context: { sender },
    }),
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
    (domain) =>
      domain !== "otp" &&
      (domain !== "account_action" || accountAction) &&
      (domain !== "reply" ||
        (!routed.injection_suspected && replyEligible(mail))) &&
      (domain !== "github" || githubRepos.size > 0) &&
      (domain !== "local_file" || Object.keys(fileRoots).length > 0),
  );
  await indexEmbeddings(mail.account, mail.id);
  if (!domains.length) return;
  const queries = routed.retrieval_queries.length
    ? routed.retrieval_queries
    : [mail.subject || mail.body.slice(0, 150)].filter(Boolean);
  const memory = await retrieve(mail, queries);
  const runSpecialist = async (domain: (typeof domains)[number]) => {
    const context = {
      ...liveContext(mail, domain, memory),
      ...workspaceContext(domain),
      sender,
    };
    const output = specialistSchema(domain).parse(
      await agentRequest("/agent", { ...common, stage: domain, context }),
    );
    return { domain, context, output };
  };
  const results: PromiseSettledResult<
    Awaited<ReturnType<typeof runSpecialist>>
  >[] = [];
  for (let start = 0; start < domains.length; start += 2)
    results.push(
      ...(await Promise.allSettled(
        domains.slice(start, start + 2).map(runSpecialist),
      )),
    );
  db.exec("BEGIN");
  try {
    for (const result of results) {
      if (result.status === "rejected") continue;
      const { domain, context, output } = result.value;
      if (domain === "account_action") {
        storeAccountActions(mail, output.operations);
        continue;
      }
      for (const operation of output.operations) {
        try {
          stageProposal(
            mail,
            domain,
            operation,
            context.citations,
            routed.injection_suspected,
          );
        } catch (error) {
          if (!(error instanceof ProposalError)) throw error;
        }
      }
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  const failed = domains.filter(
    (_, index) => results[index].status === "rejected",
  );
  if (failed.length)
    throw new Error("Mail specialists will retry: " + failed.join(", "));
}
