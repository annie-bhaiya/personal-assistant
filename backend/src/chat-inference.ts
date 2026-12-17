import {
  lookupSchema,
  lookupCandidate,
  resolveLookup,
  type PreviousLookup,
} from "./chat-lookup.js";
import { z } from "zod";
import { claimsSchema, registry, routeSchema } from "./chat-registry.js";
import { agentRequest, ModelError } from "./agent-client.js";
import { documentEvidence } from "./documents.js";
import { webEvidence } from "./web-search.js";
import { config } from "./config.js";
import { ProposalError } from "./policy.js";
import type { Args } from "./chat-reads.js";
import { DateTime } from "luxon";

// Exact shortcuts are intentionally anchored. Never silently discard an
// unrecognized qualifier or turn an explanation into a record lookup.
function shortcut(text: string) {
  const q = text
    .trim()
    .toLowerCase()
    .replace(/[?.!]$/, "");
  const one = (action: import("./chat-registry.js").Action, args: Args) => ({
    mode: "tools" as const,
    steps: [{ action, args, dependsOn: [] as number[], ordinal: undefined }],
    text: undefined,
  });
  if (
    /^(?:(?:did i (?:get|receive)|have i (?:got|received)|do i have|are there|show(?: me)?|list) )?(?:(?:any|my|new|any new) )?(?:otps?|one[- ]time (?:codes?|passwords?)|verification codes?) today$/.test(
      q,
    )
  )
    return one("verification.today", {});
  if (
    /^(?:what(?: has|['\u2019]s) been (?:going on|happening) (?:on|in|with) my git(?:hub)?(?: recently| lately)?|(?:show(?: me)? |list )?(?:my )?recent git(?:hub)? (?:activity|commits))$/.test(
      q,
    )
  )
    return {
      mode: "answer" as const,
      text: "I can list configured repositories, but I cannot read recent Git activity. Paste a commit log here and I can summarize it.",
    };
  // A recipient alone is enough to start composing, never enough to send.
  // Preserve address casing and leave qualified requests to the planner.
  const mail = text
    .trim()
    .match(
      /^(?:please\s+)?(?:(send|compose|draft)\s+(?:(?:an?|the)\s+)?e-?mail\s+to|e-?mail(?:\s+to)?)\s+(\S+?)[.!?]?$/i,
    );
  if (mail && z.email().safeParse(mail[2]).success) {
    const plan = one("mail.compose", { to: [mail[2]] });
    if (!mail[1] || mail[1].toLowerCase() === "send")
      plan.steps.push({
        action: "mail.sendDraft",
        args: {},
        dependsOn: [0],
        ordinal: undefined,
      });
    return {
      ...plan,
      text:
        plan.steps.length === 2
          ? `Draft for ${mail[2]}. Sending requires a separate confirmation.`
          : `Draft for ${mail[2]}.`,
    };
  }
  const tasks = q.match(
    /^(?:list|show|find)(?: me)? (?:my )?(?:(open|completed) )?(?:tasks|todos)$/,
  );
  if (tasks) return one("todo.list", tasks[1] ? { status: tasks[1] } : {});
  if (/^(?:create|add) (?:a )?(?:task|todo)$/.test(q))
    return one("todo.create", {});
}

export async function route(
  text: string,
  history: unknown,
  signal: AbortSignal,
  previous?: PreviousLookup,
) {
  if (!config.OLLAMA_SERVICE_KEY)
    throw new ProposalError(
      "Local inference is disabled. Choose a tool or start the extractor.",
    );
  // Definitions of the mail fields are static. Keep these requests out of
  // mailbox routing even if a small model mistakes them for draft inspection.
  const field = text
    .trim()
    .match(
      /^(?:what(?: is|['’]s)|explain) (?:the )?(bcc|cc)(?: field)?(?: in (?:an )?email)?[?.!]?$/i,
    )?.[1]
    ?.toLowerCase();
  if (field) {
    const definition =
      field === "bcc"
        ? "Bcc means blind carbon copy. Bcc recipients get the email, but their addresses are hidden from other recipients."
        : "Cc means carbon copy. Cc recipients get the email and their addresses are visible to the other recipients.";
    const answer = routeSchema.options[0].parse(
      await agentRequest(
        "/chat",
        { stage: "answer", request: { text, definition } },
        signal,
      ),
    );
    if (answer.text.trim() !== definition) answer.text = definition;
    return answer;
  }
  const known = shortcut(text);
  if (known) return known;
  const now = DateTime.now().setZone("Asia/Kolkata");
  if (lookupCandidate(text)) {
    try {
      const lookup = lookupSchema.safeParse(
        await agentRequest(
          "/chat",
          { stage: "lookup", request: { text } },
          signal,
        ),
      );
      if (lookup.success) {
        const result = resolveLookup(text, lookup.data, now, previous);
        if (result) return result;
      }
    } catch (error) {
      if (!(error instanceof ModelError && error.reason === "invalid-output"))
        throw error;
    }
  }
  // A guessed web action would otherwise turn into a public-query form
  // even when the owner only asked for a private operation.
  const publicRequest =
    /\b(?:web|internet|online|public|research|news|google it|browse|publicly)\b/i.test(
      text,
    );
  const catalog = registry
    .filter((t) => t.action !== "search.web" || publicRequest)
    .map((t) => [
      t.action,
      t.description,
      Object.keys(t.inputs.properties || {}),
    ]);
  const prediction = routeSchema.parse(
    await agentRequest(
      "/chat",
      {
        stage: "route",
        request: {
          catalog,
          now: now.toISO(),
          history,
          text,
        },
      },
      signal,
    ),
  );
  if (
    !publicRequest &&
    prediction.mode === "tools" &&
    prediction.steps.some((step) => step.action === "search.web")
  )
    return {
      mode: "clarify" as const,
      question: "What would you like me to do? You can also choose a tool.",
      choices: [],
    };
  if (
    prediction.mode === "answer" &&
    prediction.text.trim().length < 12 &&
    !/^.{1,6}$/.test(text)
  ) {
    const answer = await agentRequest(
      "/chat",
      { stage: "answer", request: { history, text } },
      signal,
    );
    return z
      .strictObject({
        mode: z.literal("answer"),
        text: z.string().min(1).max(12000),
      })
      .parse(answer);
  }
  return prediction;
}
export async function research(source: string, a: Args, signal: AbortSignal) {
  const { citations, ...coverage } =
    source === "search.web"
      ? await webEvidence(a, signal)
      : await documentEvidence(a, signal);
  let answer = "";
  const spans: { id: string; start: number; end: number }[] = [];
  if (citations.length && config.OLLAMA_SERVICE_KEY)
    try {
      const { claims } = claimsSchema.parse(
        await agentRequest(
          "/chat",
          {
            stage: "claims",
            request: {
              query: a.query,
              passages: citations.map((c) => ({ id: c.id, text: c.excerpt })),
            },
          },
          signal,
        ),
      );
      const valid = claims.flatMap((c) => {
        const i = citations.findIndex(
          (t) => t.id === c.id && t.excerpt.includes(c.quote),
        );
        if (i >= 0) {
          const start = citations[i].excerpt.indexOf(c.quote);
          spans.push({ id: c.id, start, end: start + c.quote.length });
        }
        return i < 0 ? [] : [c.quote + " [" + (i + 1) + "]"];
      });
      if (valid.length !== claims.length)
        coverage.limitations.push("Unsupported claims omitted.");
      answer = valid.join("\n");
    } catch {
      coverage.limitations.push(
        "Generation unavailable. Showing inspected passages.",
      );
    }
  return {
    answer,
    citations,
    spans,
    coverage: { ...coverage, source, asOf: new Date().toISOString() },
    outcome: !citations.length
      ? coverage.limitations.length
        ? "unavailable"
        : "no_evidence"
      : answer && !coverage.limitations.length
        ? "grounded"
        : "partial",
  };
}
