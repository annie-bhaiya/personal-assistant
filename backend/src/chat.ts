import { lookupAnswer } from "./chat-lookup.js";
import { ftsQuery } from "./rag.js";
import { ModelError } from "./agent-client.js";
import { resultSchemas } from "./chat-results.js";
import { Router } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { accountProviders, config } from "./config.js";
import { db, seal, unseal } from "./store.js";
import { atomic, beginStep, endStep, digest } from "./harness.js";
import { registry, actions, type Action } from "./chat-registry.js";
import { route, research } from "./chat-inference.js";
import { models, read, requireRecord, type Args } from "./chat-reads.js";
import { checkModel, localWrite } from "./chat-writes.js";
import { resolveInputs, refer } from "./chat-resolve.js";
import { readDrafts, remotePreview, dispatchRemote } from "./chat-provider.js";
import { ProposalError } from "./policy.js";
import { ApiError, ReconnectRequiredError } from "./providers.js";
import { authorizedPassage } from "./documents.js";
import { hasVerificationSecret } from "./mail-triage.js";

export const chat = Router();
const uuid = z.uuid();
const fields = z.record(z.string(), z.unknown());
const request = z.strictObject({
  conversation: uuid.optional(),
  boundary: z.int().nonnegative().optional(),
  turn: uuid.optional(),
  text: z.string().trim().max(8000).optional(),
  action: z.enum(actions).optional(),
  args: fields.optional(),
});
const ref = z.strictObject({ conversation: uuid, turn: uuid });
const remote = new Set([
  "mail.sendDraft",
  "mail.compose",
  "mail.editDraft",
  "mail.forwardDraft",
  "mail.archive",
  "mail.setRead",
]);
const running = new Map<string, AbortController>();
const session = (id: unknown) => digest(uuid.parse(id));
const highWater = () =>
  Number(db.prepare("SELECT max(seq) n FROM chat_messages").get()?.n || 0);
function sensitive(text: string) {
  return (
    hasVerificationSecret("", text) ||
    /\b(?:bearer\s+\S+|(?:access_token|refresh_token|client_secret|password|api[_-]?key|otp|passcode)\s*["']?\s*[:=]\s*\S+)|https?:\/\/\S*(?:[?&](?:state|code|token)=|verify|confirm|activate)/i.test(
      text,
    )
  );
}
function safe(value: any): any {
  if (typeof value === "string") return sensitive(value) ? "[private]" : value;
  if (Array.isArray(value)) return value.map(safe);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, safe(v)]),
    );
  return value;
}
function stored(result: Args) {
  if (
    result.action?.startsWith("verification.") &&
    result.action !== "verification.today" &&
    result.state === "result"
  )
    return {
      ...result,
      data: {
        private: true,
        noticeId: result.data.noticeId || result.data.args?.noticeId,
      },
    };
  if (result.action === "search.documents" && result.data.citations) {
    // Store spans, never the contents of revocable sources.
    const spans = result.data.spans || [];
    return {
      ...result,
      data: {
        ...result.data,
        spans,
        answer: "",
        citations: result.data.citations.map((c: Args) => ({ id: c.id })),
      },
    };
  }
  if (result.state === "clarify")
    return { ...result, data: { ...result.data, choices: {} } };
  return result;
}
function save(turn: string, conversation: string, body: Args, state: string) {
  const value = safe({ ...body, results: body.results?.map(stored) });
  db.prepare(
    "INSERT INTO chat_messages(conversation,turn,role,body,created) VALUES(?,?,'assistant',?,?) ON CONFLICT(turn,role) DO UPDATE SET body=excluded.body",
  ).run(conversation, turn, JSON.stringify(value), Date.now());
  db.prepare("UPDATE runs SET state=? WHERE id=?").run(state, turn);
}
function history(
  conversation: string | undefined,
  boundary: number,
  before = Number.MAX_SAFE_INTEGER,
  limit = 60,
): Args[] {
  const mark = conversation
    ? Number(
        requireRecord(
          db
            .prepare("SELECT boundary FROM conversations WHERE id=?")
            .get(conversation),
        ).boundary,
      )
    : boundary;
  return db
    .prepare(
      "SELECT m.*,c.title FROM chat_messages m JOIN conversations c ON c.id=m.conversation WHERE (m.conversation=? OR m.seq<=?) AND m.seq<? ORDER BY seq DESC LIMIT ?",
    )
    .all(conversation || "", mark, before, limit)
    .reverse()
    .map((r) => ({
      ...r,
      body: JSON.parse(String(r.body)),
      inherited: r.conversation !== conversation,
    }));
}
chat.get("/", async (req, res) => {
  const conversation = uuid.optional().parse(req.query.conversation);
  const boundary = Math.min(
    highWater(),
    z.coerce
      .number()
      .int()
      .nonnegative()
      .optional()
      .parse(req.query.boundary) ?? highWater(),
  );
  const rows = history(
    conversation,
    boundary,
    z.coerce.number().int().positive().optional().parse(req.query.before),
    61,
  );
  const more = rows.length > 60;
  if (more) rows.shift();
  for (const row of rows)
    for (const result of row.body.results || []) {
      if (result.action === "search.documents" && result.data.citations) {
        result.data.citations = (
          await Promise.all(
            result.data.citations.map((c: Args) =>
              authorizedPassage(c.id).catch(() => null),
            ),
          )
        ).filter(Boolean);
        if (
          !result.data.citations.length &&
          result.data.outcome !== "no_evidence"
        )
          result.data.outcome = "unavailable";
        result.data.answer = (result.data.spans || [])
          .flatMap((span: Args) => {
            const i = result.data.citations.findIndex(
              (c: Args) => c.id === span.id,
            );
            return i < 0
              ? []
              : [
                  result.data.citations[i].excerpt.slice(span.start, span.end) +
                    " [" +
                    (i + 1) +
                    "]",
                ];
          })
          .join("\n");
      }
      if (result.state === "preview") {
        const p = db
          .prepare(
            "SELECT * FROM previews WHERE token=? AND session=? AND state='preview' AND expires>?",
          )
          .get(
            result.data.token || "",
            session(req.get("X-Chat-Session")),
            Date.now(),
          );
        if (row.inherited || !p) {
          result.state = "expired";
          delete result.data.token;
        }
      }
      if (
        result.state === "clarify" &&
        !row.inherited &&
        result.action &&
        db
          .prepare("SELECT 1 FROM runs WHERE id=? AND scope=?")
          .get(row.turn, session(req.get("X-Chat-Session")))
      )
        try {
          result.data =
            (await resolveInputs(
              result.action,
              result.data.args || {},
              conversation!,
              true,
            )) || result.data;
        } catch {
          result.state = "expired";
        }
    }
  const disabled = process.env.CHAT_DISABLED_ACTIONS?.split(",") || [];
  const catalog = registry.map((t) => ({
    ...t,
    disabled:
      disabled.includes(t.action) ||
      ([
        "mail.compose",
        "mail.forwardDraft",
        "mail.sendDraft",
        "mail.editDraft",
        "reply.draft",
      ].includes(t.action) &&
        config.AGENT_REPLY_DRAFTS !== "1") ||
      (t.action === "search.web" && !process.env.BRAVE_SEARCH_KEY) ||
      (t.action === "search.documents" && !process.env.CHAT_DOCUMENT_ROOTS) ||
      (t.action.startsWith("files.save") && !config.ALLOWED_FILE_ROOTS) ||
      (t.action.startsWith("github.") &&
        t.write &&
        !config.ALLOWED_GITHUB_REPOS),
  }));
  res.json({
    boundary,
    more,
    messages: rows,
    conversations: db
      .prepare("SELECT * FROM conversations ORDER BY created DESC")
      .all(),
    registry: catalog,
    accounts: [...accountProviders.keys()],
  });
});
chat.get("/source/:id", async (req, res) =>
  res.json(await authorizedPassage(req.params.id)),
);
type Step = {
  action: Action;
  args: Args;
  dependsOn: number[];
  ordinal?: number;
};
type Plan = { steps: Step[]; text?: string; explicit: boolean };
function details(turn: string, conversation: string, owner: string) {
  const run = requireRecord(
    db
      .prepare("SELECT * FROM runs WHERE id=? AND scope=? AND origin='chat'")
      .get(turn, owner),
  );
  const r = requireRecord(
    db
      .prepare(
        "SELECT body FROM chat_messages WHERE turn=? AND conversation=? AND role='assistant'",
      )
      .get(turn, conversation),
  );
  return {
    run,
    body: JSON.parse(String(r.body)),
    plan: run.plan ? (unseal(String(run.plan)) as Plan) : null,
  };
}
function cancel(turn: string, conversation: string, owner: string) {
  const run = requireRecord(
    db
      .prepare(
        "SELECT state FROM runs WHERE id=? AND scope=? AND EXISTS(SELECT 1 FROM chat_messages WHERE turn=? AND conversation=?)",
      )
      .get(turn, owner, turn, conversation),
  );
  if (!["running", "preview", "clarify"].includes(String(run.state)))
    throw new ProposalError("Already dispatched or finished");
  running.get(turn)?.abort();
  db.prepare(
    "UPDATE previews SET state='cancelled' WHERE turn=? AND state='preview'",
  ).run(turn);
  const prev = db
    .prepare("SELECT body FROM chat_messages WHERE turn=? AND role='assistant'")
    .get(turn);
  const results = prev ? JSON.parse(String(prev.body)).results || [] : [];
  const receipt = {
    action: "chat.cancel",
    state: "result",
    data: { turnId: turn, state: "cancelled" },
  };
  save(
    turn,
    conversation,
    {
      mode: "tools",
      results: [
        ...results.filter(
          (r: Args) => !["preview", "clarify"].includes(r.state),
        ),
        receipt,
      ],
    },
    "cancelled",
  );
  return receipt.data;
}
chat.post("/cancel", (req, res) => {
  const { turn, conversation } = ref.parse(req.body);
  res.json(cancel(turn, conversation, session(req.get("X-Chat-Session"))));
});
function errorData(e: unknown) {
  if (e instanceof ModelError)
    return {
      code: e.reason,
      message:
        e.reason === "model-missing"
          ? "Install a local chat model or choose a tool."
          : e.reason === "invalid-output"
            ? "The model returned invalid data. Try a tool."
            : "Local extractor unavailable. Choose a tool.",
    };
  return {
    code: e instanceof ProposalError ? "invalid_action" : "unavailable",
    message:
      e instanceof ProposalError
        ? e.message
        : e instanceof ApiError
          ? "Provider unavailable. Check Connections."
          : "Local inference or source unavailable. Retry or choose a tool.",
  };
}
async function advance(
  turn: string,
  conversation: string,
  owner: string,
  plan: Plan,
  results: Args[],
  signal: AbortSignal,
) {
  const body = { mode: "tools", text: plan.text, results };
  const seen = new Set<string>();
  for (const [i, step] of plan.steps.entries()) {
    const { action, args: a } = step;
    const key = digest([action, a]);
    if (i < results.length) {
      seen.add(key);
      continue;
    }
    const stage = String(i);
    beginStep(turn, stage);
    let state = "result",
      data: any;
    try {
      signal.throwIfAborted();
      if (
        seen.has(key) ||
        step.dependsOn.some((j) => j >= i || results[j]?.state !== "result")
      )
        throw new ProposalError("Repeated step or incomplete prerequisite");
      seen.add(key);
      for (const j of step.dependsOn)
        refer(action, a, results[j], step.ordinal);
      if (process.env.CHAT_DISABLED_ACTIONS?.split(",").includes(action))
        throw new ProposalError("Capability disabled by configuration");
      const missing = await resolveInputs(
        action,
        a,
        conversation,
        plan.explicit,
        plan.steps.some(
          (next) =>
            next.action === "mail.sendDraft" && next.dependsOn.includes(i),
        ),
      );
      if (missing) {
        state = "clarify";
        data = missing;
      } else if (registry.find((t) => t.action === action)!.write) {
        await checkModel(action, a);
        const summary = remote.has(action)
          ? await remotePreview(action, a)
          : localWrite(action, a, turn);
        if (JSON.stringify(safe(summary)) !== JSON.stringify(summary))
          throw new ProposalError(
            "Review sensitive content privately in the provider",
          );
        const token = randomUUID(),
          expires = Date.now() + 600000;
        signal.throwIfAborted();
        db.prepare(
          "INSERT INTO previews VALUES(?,?,?,?,?,?,?,?,'preview',NULL)",
        ).run(
          token,
          owner,
          conversation,
          turn,
          action,
          seal(a),
          digest(summary),
          expires,
        );
        state = "preview";
        data = {
          token,
          action,
          args: a,
          summary,
          expiresAt: new Date(expires).toISOString(),
        };
      } else if (action === "chat.cancel")
        data = cancel(a.turnId, conversation, owner);
      else if (action === "mail.getDraft" || action === "mail.listDrafts")
        data = await readDrafts(action, a);
      else if (action.startsWith("search."))
        data = await research(action, a, signal);
      else data = await read(action, a);
      if (state === "result") data = resultSchemas[action].parse(data);
      if (data == null || typeof data !== "object")
        throw new ProposalError("Missing action result");
    } catch (e) {
      data = errorData(e);
      state = "error";
    }
    signal.throwIfAborted();
    const result = safe({ action, state, data, args: a });
    if (!plan.explicit && plan.steps.length === 1 && state === "result") {
      const answer = lookupAnswer(action, a, result.data);
      if (answer) body.text = answer;
    }
    results.push(result);
    atomic(() => {
      endStep(
        turn,
        stage,
        state === "result" ? "done" : state,
        [digest(a)],
        action,
      );
      save(turn, conversation, body, state === "result" ? "running" : state);
    });
    if (["preview", "clarify"].includes(state)) return body;
  }
  save(turn, conversation, body, "done");
  return body;
}
function signalFor(turn: string, res: import("express").Response) {
  const controller = new AbortController();
  running.set(turn, controller);
  res.once("close", () => {
    controller.abort();
    if (running.get(turn) === controller) running.delete(turn);
  });
  return AbortSignal.any([controller.signal, AbortSignal.timeout(150000)]);
}
chat.post("/", async (req, res) => {
  const input = request.parse(req.body),
    owner = session(req.get("X-Chat-Session"));
  const text = input.text || input.action;
  if (!text) throw new ProposalError("Enter a question or choose a tool");
  if (
    sensitive(text) ||
    JSON.stringify(safe(input.args)) !== JSON.stringify(input.args)
  )
    throw new ProposalError(
      "Use private verification controls. Remove credentials or verification details.",
    );
  const turn = input.turn || randomUUID(),
    conversation = input.conversation || randomUUID();
  const existing = db
    .prepare("SELECT conversation FROM chat_messages WHERE turn=?")
    .get(turn);
  if (existing) {
    const prior = details(turn, String(existing.conversation), owner);
    res.json({ conversation: existing.conversation, turn, ...prior.body });
    return;
  }
  const boundary = Math.min(highWater(), input.boundary ?? highWater());
  const prior = history(input.conversation, boundary, undefined, 100);
  atomic(() => {
    if (!input.conversation)
      db.prepare("INSERT INTO conversations VALUES(?,?,?,?)").run(
        conversation,
        text.slice(0, 70),
        boundary,
        Date.now(),
      );
    db.prepare(
      "INSERT INTO runs VALUES(?,'chat',?,?,'chat-1','running',NULL,?)",
    ).run(turn, owner, digest(input), Date.now());
    db.prepare(
      "INSERT INTO chat_messages(conversation,turn,role,body,created) VALUES(?,?,'owner',?,?)",
    ).run(conversation, turn, JSON.stringify({ text }), Date.now());
  });
  const signal = signalFor(turn, res);
  const respond = (body: Args) =>
    res.json(safe({ conversation, turn, ...body }));
  try {
    // The displayed timeline includes other conversations. Only search it
    // for explicit recall. Ordinary references need just the preceding turn.
    const recall =
      /\b(?:earlier (?:chat|conversation|message|answer)|previously|last time|our (?:chat|conversation)|(?:i|we|you) (?:say|ask|discuss|mention|said|asked|discussed|mentioned))\b/i.test(
        text,
      );
    const followUp =
      /^(?:and|what about|how about|yes|no|continue|try again)\b|\b(?:it|its|that|those|these|them|same|former|latter|above|first|second|third|last one)\b/i.test(
        text,
      );
    const latest = prior.at(-1);
    const recent = recall
      ? prior.slice(-8)
      : latest &&
          (followUp || (!latest.inherited && latest.body.mode === "clarify"))
        ? prior.filter((row) => row.turn === latest.turn)
        : [];
    const match = recall && ftsQuery(text);
    const mark = Number(
      db
        .prepare("SELECT boundary FROM conversations WHERE id=?")
        .get(conversation)!.boundary,
    );
    const relevant: Args[] = match
      ? db
          .prepare(
            "SELECT m.role,m.body,m.seq FROM chat_fts JOIN chat_messages m ON m.seq=chat_fts.rowid WHERE chat_fts MATCH ? AND (m.conversation=? OR m.seq<=?) AND m.turn<>? ORDER BY bm25(chat_fts) LIMIT 6",
          )
          .all(match, conversation, mark, turn)
          .filter((r) => !recent.some((t) => t.seq === r.seq))
          .map((r) => ({ ...r, body: JSON.parse(String(r.body)) }))
      : [];
    const historyForModel = [...relevant, ...recent]
      .filter(
        (r) =>
          !r.body.results?.some((t: Args) =>
            t.action?.startsWith("verification."),
          ),
      )
      .slice(-12)
      .map((r) => [
        r.role,
        JSON.stringify(r.body, (k, v) =>
          ["token", "choices", "inputs"].includes(k) ? undefined : v,
        ).slice(0, 1100),
      ]);
    const previous = latest?.body.results?.at(-1);
    const routed = input.action
      ? {
          mode: "tools" as const,
          steps: [
            {
              action: input.action,
              args: input.args || {},
              dependsOn: [],
            } as Step,
          ],
          text: undefined,
        }
      : await route(
          text,
          historyForModel,
          signal,
          previous?.state === "result" ? previous : undefined,
        );
    signal.throwIfAborted();
    if (routed.mode !== "tools") {
      save(
        turn,
        conversation,
        routed,
        routed.mode === "clarify" ? "clarify" : "done",
      );
      respond(routed);
      return;
    }
    if (
      routed.steps.some(
        (s) => s.action === "chat.cancel" && s.args.turnId === turn,
      )
    )
      throw new ProposalError("Cannot cancel the current request");
    const plan: Plan = {
      steps: routed.steps,
      text: routed.text,
      explicit: !!input.action,
    };
    for (const s of plan.steps) {
      if (
        !input.action &&
        ["mail.compose", "mail.forwardDraft", "mail.editDraft"].includes(
          s.action,
        )
      ) {
        const content = s.action === "mail.editDraft" ? s.args.changes : s.args;
        for (const name of ["to", "cc", "bcc"]) {
          const list = content?.[name];
          if (!Array.isArray(list)) continue;
          const visible = prior
            .flatMap((r) => r.body.results || [])
            .filter(
              (r) =>
                r.action === "mail.addresses" &&
                r.args?.account === s.args.account,
            )
            .flatMap((r) => r.data || []);
          if (
            list.some(
              (v) =>
                typeof v === "string" &&
                v.includes("@") &&
                !text.toLowerCase().includes(v.toLowerCase()) &&
                !visible.some((r) => r.address === v),
            )
          )
            content[name] = [""];
        }
      }
      if (!input.action && s.action === "search.web") {
        // Never let model-produced text become the outbound search query.
        const wording = text.match(
          /^(?:search (?:the )?web for|web search) (.+)$/i,
        )?.[1];
        s.args = wording && plan.steps.length === 1 ? { query: wording } : {};
        if (s.args.query) plan.explicit = true;
      }
      if (
        !input.action &&
        s.action === "mail.sendDraft" &&
        !s.dependsOn.length
      ) {
        const shown = prior
          .flatMap((r) => r.body.results || [])
          .some(
            (r) =>
              r.data?.draftId === s.args.draftId &&
              r.data?.account === s.args.account,
          );
        if (!shown) delete s.args.draftId;
      }
      if (!input.action && s.ordinal && !s.dependsOn.length) {
        const compatible = (r: Args) => {
          if (s.action.startsWith("calendar."))
            return r.data.events || r.action === "calendar.pending";
          if (s.action.startsWith("todo.")) return r.action === "todo.list";
          if (s.action.startsWith("mail."))
            return [
              "mail.find",
              "mail.thread",
              "mail.listDrafts",
              "mail.addresses",
            ].includes(r.action);
          return (
            s.action.split(".")[0] === r.action.split(".")[0] &&
            Array.isArray(r.data)
          );
        };
        const previous = prior
          .flatMap((r) => r.body.results || [])
          .reverse()
          .find((r) => r.state === "result" && compatible(r));
        if (previous) refer(s.action, s.args, previous, s.ordinal);
      }
    }
    db.prepare("UPDATE runs SET plan=? WHERE id=?").run(seal(safe(plan)), turn);
    respond(await advance(turn, conversation, owner, safe(plan), [], signal));
  } catch (e) {
    if (
      db.prepare("SELECT state FROM runs WHERE id=?").get(turn)?.state !==
      "cancelled"
    ) {
      const previous = db
        .prepare(
          "SELECT body FROM chat_messages WHERE turn=? AND role='assistant'",
        )
        .get(turn);
      const body = {
        mode: "error",
        ...errorData(e),
        results: previous ? JSON.parse(String(previous.body)).results : [],
      };
      save(turn, conversation, body, "error");
      respond(body);
    }
  }
});
chat.post("/resolve", async (req, res) => {
  const { turn, conversation, args } = ref
      .extend({ args: fields })
      .parse(req.body),
    owner = session(req.get("X-Chat-Session"));
  const { plan, body, run } = details(turn, conversation, owner);
  if (
    !plan ||
    run.state !== "clarify" ||
    JSON.stringify(safe(args)) !== JSON.stringify(args)
  )
    throw new ProposalError("Start a fresh request");
  const results = body.results.slice(0, -1);
  const step = plan.steps[results.length];
  step.args = { ...step.args, ...args };
  db.prepare("UPDATE runs SET state='running',plan=? WHERE id=?").run(
    seal(plan),
    turn,
  );
  const one = { ...plan, explicit: true };
  // Explicit form values apply to this step only.
  for (const later of one.steps.slice(results.length + 1))
    if (!plan.explicit) {
      delete later.args.wholeMailbox;
      if (later.action === "search.web") delete later.args.query;
    }
  res.json({
    turn,
    conversation,
    ...(await advance(
      turn,
      conversation,
      owner,
      one,
      results,
      signalFor(turn, res),
    )),
  });
});
chat.post("/confirm", async (req, res) => {
  const { token, conversation, turn } = ref
      .extend({ token: uuid })
      .parse(req.body),
    owner = session(req.get("X-Chat-Session"));
  const get = () =>
    requireRecord(
      db
        .prepare(
          "SELECT * FROM previews WHERE token=? AND conversation=? AND turn=? AND session=?",
        )
        .get(token, conversation, turn, owner),
    );
  const p = get();
  if (p.receipt) {
    res.json(JSON.parse(String(p.receipt)));
    return;
  }
  const check = () => {
    const row = get();
    if (row.state !== "preview" || Number(row.expires) <= Date.now())
      throw new ProposalError(
        "Preview expired, cancelled or already dispatched",
      );
  };
  check();
  const action = p.action as Action,
    a = unseal(String(p.args)),
    isRemote = remote.has(action);
  const { plan, body } = details(turn, conversation, owner);
  if (!plan) throw new ProposalError("Expired request");
  await checkModel(action, a);
  if (
    process.env.CHAT_DISABLED_ACTIONS?.split(",").includes(action) ||
    (a.account && !accountProviders.has(a.account))
  )
    throw new ProposalError("Capability unavailable");
  const summary = isRemote
    ? await remotePreview(action, a)
    : localWrite(action, a, turn);
  check();
  if (digest(summary) !== p.version) {
    db.prepare("UPDATE previews SET state='stale' WHERE token=?").run(token);
    throw new ProposalError("The target changed. Request a fresh preview.");
  }
  const results = body.results.slice(0, -1);
  const finish = (data: any, state = "result") => {
    if (state !== "error") data = resultSchemas[action].parse(data);
    const result = safe({ action, state, data, args: a });
    const response = {
      conversation,
      turn,
      mode: "tools",
      results: [...results.map(stored), result],
    };
    db.prepare("UPDATE previews SET state=?,receipt=? WHERE token=?").run(
      state,
      JSON.stringify(response),
      token,
    );
    endStep(turn, String(results.length), "done", [digest(data)], state);
    save(turn, conversation, response, "done");
    return response;
  };
  let response;
  if (isRemote) {
    if (
      action === "mail.editDraft" &&
      db
        .prepare(
          "SELECT 1 FROM previews WHERE token<>? AND state='dispatched' AND action='mail.editDraft'",
        )
        .get(token)
    )
      throw new ProposalError("Another draft edit is in progress.");
    atomic(() => {
      if (
        action === "mail.sendDraft" &&
        !db
          .prepare(
            "UPDATE tracked_drafts SET state='submitting' WHERE account=? AND id=? AND state='draft'",
          )
          .run(a.account, a.draftId).changes
      )
        throw new ProposalError("Already submitted");
      db.prepare("UPDATE previews SET state='dispatched' WHERE token=?").run(
        token,
      );
      db.prepare("UPDATE runs SET state='dispatched' WHERE id=?").run(turn);
    });
    try {
      const value = await dispatchRemote(action, a, summary);
      response = atomic(() => {
        if (action === "mail.sendDraft")
          db.prepare(
            "UPDATE tracked_drafts SET state='submitted' WHERE account=? AND id=?",
          ).run(a.account, a.draftId);
        return finish(value);
      });
    } catch (e) {
      const rejected =
        e instanceof ReconnectRequiredError ||
        (e instanceof ApiError && [400, 401, 403, 404, 422].includes(e.status));
      response = atomic(() => {
        if (action === "mail.sendDraft")
          db.prepare(
            "UPDATE tracked_drafts SET state=? WHERE account=? AND id=?",
          ).run(rejected ? "draft" : "uncertain", a.account, a.draftId);
        return finish(
          {
            draftId: a.draftId,
            status: rejected ? "rejected" : "uncertain",
            providerRef: null,
            message: rejected
              ? "Check permissions and refresh."
              : "Check the provider before taking further action.",
          },
          "error",
        );
      });
    }
  } else
    response = atomic(() => {
      const result = localWrite(action, a, turn, true);
      return finish(
        result,
        result.queued || result.status === "queued" || result.publication
          ? "queued"
          : "result",
      );
    });
  if (action === "ollama.select") {
    response.results.at(-1).data = await models();
    atomic(() => {
      db.prepare("UPDATE previews SET receipt=? WHERE token=?").run(
        JSON.stringify(response),
        token,
      );
      save(turn, conversation, response, "done");
    });
  }
  if (
    response.results.length < plan.steps.length &&
    response.results.at(-1).state === "result"
  ) {
    const next = await advance(
      turn,
      conversation,
      owner,
      plan,
      response.results,
      signalFor(turn, res),
    );
    res.json({ turn, conversation, ...next });
    return;
  }
  res.json(response);
});
export function recoverChat() {
  atomic(() => {
    for (const p of db
      .prepare("SELECT * FROM previews WHERE state='dispatched'")
      .all()) {
      const data = {
        status: "uncertain",
        message: "Check the provider. No automatic retry.",
      };
      const receipt = {
        turn: p.turn,
        conversation: p.conversation,
        mode: "tools",
        results: [{ action: p.action, state: "error", data }],
      };
      save(String(p.turn), String(p.conversation), receipt, "uncertain");
      db.prepare(
        "UPDATE previews SET state='uncertain',receipt=? WHERE token=?",
      ).run(JSON.stringify(receipt), p.token);
    }
    db.exec(
      "UPDATE tracked_drafts SET state='uncertain' WHERE state='submitting'",
    );
    for (const row of db
      .prepare(
        "SELECT r.id,m.conversation FROM runs r JOIN chat_messages m ON r.id=m.turn AND m.role='owner' WHERE origin='chat' AND state='running'",
      )
      .all()) {
      const previous = db
        .prepare(
          "SELECT body FROM chat_messages WHERE turn=? AND role='assistant'",
        )
        .get(row.id);
      const results = previous ? JSON.parse(String(previous.body)).results : [];
      save(
        String(row.id),
        String(row.conversation),
        {
          mode: "error",
          message: "Interrupted. Check prior receipts before retrying.",
          results,
        },
        "interrupted",
      );
    }
  });
}
