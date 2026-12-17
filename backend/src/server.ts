import { chat, recoverChat } from "./chat.js";
import express from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { accountProviders, config, extractorOrigin } from "./config.js";
import {
  extractorModelHeaders,
  generationModelSetting,
} from "./agent-client.js";
import {
  account,
  db,
  enqueue,
  enqueueCalendarPublish,
  setting,
  setSetting,
} from "./store.js";
import {
  authUrl,
  connect,
  googleGmailPermissionsGranted,
  microsoftMailWriteGranted,
  OAuthConsentError,
  provider,
} from "./providers.js";
import { meals, menu, common, zone } from "./meals.js";
import { schedule, work } from "./sync.js";
import {
  decideProposal,
  decisionSchema,
  getProposal,
  listProposals,
  proposalFilters,
  viewProposal,
} from "./proposals.js";
import { ProposalError } from "./policy.js";
import { domainSchema } from "./agent-types.js";
import { recoverExecutions } from "./executors.js";
import { organizationMailSummary } from "./organization-mail.js";
import { verificationInbox } from "./verification-mail.js";
export const app = express();
app.disable("x-powered-by");
app.use(
  helmet({
    contentSecurityPolicy: { directives: { upgradeInsecureRequests: null } },
  }),
);
app.get("/health", (_req, res) =>
  res.json({
    status: "ok",
    mode: "polling",
    pollIntervalSeconds: config.POLL_INTERVAL_SECONDS,
  }),
);
app.use(
  "/api",
  (req, res, next) => {
    const host = req.get("host") ?? "";
    const origin = req.get("origin");
    const fetchSite = req.get("sec-fetch-site");
    res.set("Cache-Control", "no-store");
    if (
      !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i.test(host) ||
      (origin !== undefined &&
        origin !== "http://" + host.toLowerCase().replace(/:80$/, "")) ||
      (fetchSite !== undefined && !["same-origin", "none"].includes(fetchSite))
    ) {
      res
        .status(403)
        .json({ error: "Use the local dashboard or a loopback API address." });
      return;
    }
    next();
  },
  rateLimit({ windowMs: 60000, limit: 120 }),
);
app.use(express.json({ limit: "256kb" }));
app.use("/api/chat", chat);
async function extractorStatus() {
  const upstream = await fetch(new URL("/ready", extractorOrigin), {
    redirect: "error",
    headers: extractorModelHeaders(),
    signal: AbortSignal.timeout(6000),
  });
  return z
    .object({
      status: z.enum(["ready", "model-missing", "ollama-unavailable"]),
      model: z.string().max(200).optional(),
      models: z.array(z.string().max(200)).default([]),
    })
    .parse(await upstream.json());
}

app.get("/api/activity", (_req, res) => {
  const stages = db
    .prepare(
      "SELECT r.origin,s.stage,s.status,s.attempts,s.elapsed,s.reason,s.started FROM run_steps s JOIN runs r ON r.id=s.run ORDER BY s.started DESC LIMIT 20",
    )
    .all();
  const inference = db
    .prepare(
      "SELECT lane,count(*) calls,round(avg(elapsed)) meanMs,sum(outcome<>'ok') failures FROM inference_activity GROUP BY lane",
    )
    .all();
  const documents = db
    .prepare("SELECT status,count(*) count FROM documents GROUP BY status")
    .all();
  res.json({ stages, inference, documents });
});
app.get("/api/status", async (_req, res) => {
  const local = { pollIntervalSeconds: config.POLL_INTERVAL_SECONDS };
  if (!config.OLLAMA_SERVICE_KEY) {
    res.json({ ...local, extractor: { status: "disabled" } });
    return;
  }
  try {
    const preferredModel = setting(generationModelSetting) || null;
    const extractor = await extractorStatus();
    res.json({ ...local, extractor: { ...extractor, preferredModel } });
  } catch {
    res.json({ ...local, extractor: { status: "unavailable" } });
  }
});
app.put("/api/ollama/model", async (req, res) => {
  const { model } = z
    .object({ model: z.string().min(1).max(200).nullable() })
    .strict()
    .parse(req.body);
  if (model) {
    const current = config.OLLAMA_SERVICE_KEY
      ? await extractorStatus().catch(() => null)
      : null;
    if (!current || current.status === "ollama-unavailable") {
      res.status(503).json({ error: "Could not load local Ollama models." });
      return;
    }
    if (!current.models.includes(model)) {
      res.status(400).json({ error: "Choose an installed Ollama chat model." });
      return;
    }
  }
  setSetting(generationModelSetting, model ?? "");
  res.json({ model });
});
app.get("/api/accounts", (_req, res) =>
  res.json(
    Array.from(accountProviders, ([email, service]) => {
      const stored = account(email);
      const reconnectRequired = Boolean(stored?.reconnect_required);
      return {
        email,
        provider: service,
        connected: Boolean(stored) && !reconnectRequired,
        reconnectRequired,
        ...(service === "microsoft" && stored
          ? {
              mailPermissionsUpdateRequired: !microsoftMailWriteGranted(stored),
            }
          : {}),
        gmailPermissionsUpdateRequired:
          service === "google" &&
          Boolean(
            stored &&
            !reconnectRequired &&
            !googleGmailPermissionsGranted(stored),
          ),
      };
    }),
  ),
);
app.post("/api/accounts/:email/connect", (req, res) => {
  const email = req.params.email.toLowerCase();
  if (!accountProviders.has(email)) {
    res.status(400).json({ error: "Account not allowlisted" });
    return;
  }
  const state = randomBytes(32).toString("hex");
  const url = authUrl(email, state);
  db.prepare("DELETE FROM oauth_states WHERE expires<?").run(Date.now());
  db.prepare("INSERT INTO oauth_states VALUES(?,?,?)").run(
    state,
    email,
    Date.now() + 600000,
  );
  res.json({ url });
});
app.get("/oauth/:provider/callback", async (req, res) => {
  const state = typeof req.query.state === "string" ? req.query.state : "";
  const row = db
    .prepare("DELETE FROM oauth_states WHERE state=? RETURNING *")
    .get(state) as any;
  if (
    !row ||
    row.expires < Date.now() ||
    accountProviders.get(row.email) !== req.params.provider ||
    typeof req.query.code !== "string"
  ) {
    res
      .status(400)
      .send("Invalid or expired OAuth callback. Restart connection.");
    return;
  }
  try {
    await connect(row.email, req.query.code);
  } catch (error) {
    if (!(error instanceof OAuthConsentError)) throw error;
    res.status(400).type("text").send(error.message);
    return;
  }
  if (provider(row.email) === "google") {
    enqueue("gmail", row.email);
    enqueue("calendar", row.email);
    if (row.email === config.GOOGLE_TARGET_ACCOUNT) enqueueCalendarPublish();
  } else enqueue("microsoft", row.email);
  res.type("text").send("Account connected. You can close this window.");
});
app.get("/api/menu", (_req, res) =>
  res.json({
    timezone: zone,
    timings: {
      breakfast: ["07:30", "09:30"],
      lunch: ["12:00", "14:00"],
      dinner: ["19:30", "21:30"],
    },
    weekStarts: "Monday",
    menu,
    common,
    source: "messmenu.jpeg",
  }),
);
app.get("/api/events", (req, res) => {
  const range = z
    .object({
      from: z.string().datetime({ offset: true }),
      to: z.string().datetime({ offset: true }),
    })
    .safeParse(req.query);
  if (!range.success) {
    res.status(400).json({
      error:
        "from and to must be actual ISO 8601 timestamps with a timezone, for example from=2026-12-01T00:00:00Z&to=2026-12-08T00:00:00Z. The word ISO is a placeholder.",
    });
    return;
  }
  const from = new Date(range.data.from).toISOString(),
    to = new Date(range.data.to).toISOString();
  if (to <= from || Date.parse(to) - Date.parse(from) > 93 * 86400000) {
    res
      .status(400)
      .json({ error: "Use an increasing range of at most 93 days" });
    return;
  }
  const events = db
    .prepare(
      "SELECT * FROM events WHERE start<? AND end>? AND status NOT IN ('dismissed','cancelled') ORDER BY start",
    )
    .all(to, from);
  res.json({
    timezone: zone,
    events: [...events, ...meals(from, to)].sort((a: any, b: any) =>
      a.start.localeCompare(b.start),
    ),
  });
});
app.get("/api/review", (_req, res) =>
  res.json(
    db
      .prepare("SELECT * FROM events WHERE status='review' ORDER BY start")
      .all(),
  ),
);
app.get("/api/mail-sorter", (_req, res) =>
  res.json(
    db
      .prepare(
        `SELECT id,subject,sender,account_email,status,substr(current_turn_text,1,450) AS excerpt FROM mail_sort
    JOIN email_messages ON id=message_id WHERE status IN ('review','needs_access')
    ORDER BY received_at DESC`,
      )
      .all(),
  ),
);
app.post("/api/mail-sorter", (req, res) => {
  const { ids } = z
    .object({ ids: z.array(z.string().min(1)).min(1) })
    .strict()
    .parse(req.body);
  db.exec("BEGIN");
  let queued: number;
  try {
    const messages = db
      .prepare(
        `UPDATE mail_sort SET status='pending'
      WHERE status IN ('review','needs_access')
        AND message_id IN (SELECT value FROM json_each(?))
      RETURNING message_id`,
      )
      .all(JSON.stringify(ids));
    for (const { message_id } of messages)
      enqueue("sort-trash", String(message_id));
    queued = messages.length;
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  res.json({ queued });
});
app.post("/api/mail-sorter/:id", (req, res) => {
  const { decision } = z
    .object({ decision: z.enum(["keep", "trash"]) })
    .parse(req.body);
  db.exec("BEGIN");
  try {
    const changed = db
      .prepare(
        "UPDATE mail_sort SET status=? WHERE message_id=? AND status IN ('review','needs_access')",
      )
      .run(decision === "trash" ? "pending" : "kept", req.params.id);
    if (changed.changes && decision === "trash")
      enqueue("sort-trash", req.params.id);
    db.exec("COMMIT");
    res
      .status(changed.changes ? 200 : 409)
      .json({ applied: Boolean(changed.changes) });
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
});
app.get("/api/proposals", (req, res) => {
  const filters = proposalFilters.parse(req.query);
  res.json(listProposals(filters.domain, filters.status));
});
app.patch("/api/proposals/:id", (req, res) => {
  res.json(decideProposal(req.params.id, decisionSchema.parse(req.body)));
});
app.post("/api/proposals/:id/execute", (req, res) => {
  const { domain } = z
    .object({ domain: domainSchema })
    .strict()
    .parse(req.body);
  const proposal = getProposal(req.params.id);
  if (!proposal || proposal.domain !== domain)
    throw new ProposalError("Proposal not found", 404);
  if (proposal.status === "approved") enqueue("proposal", proposal.proposal_id);
  else if (!["executing", "executed"].includes(proposal.status))
    throw new ProposalError("Only an approved proposal can execute");
  res.status(202).json(viewProposal(proposal));
});
app.get("/api/organization-mail", (_req, res) => {
  res.json(organizationMailSummary());
});
app.get("/api/verification", (_req, res) => res.json(verificationInbox()));
app.get("/api/todos", (_req, res) => {
  res.json(
    db
      .prepare(
        "SELECT * FROM todos ORDER BY status DESC,due_at,todo_id LIMIT 200",
      )
      .all(),
  );
});
app.patch("/api/events/:id", (req, res) => {
  const { status } = z
    .object({ status: z.enum(["confirmed", "dismissed"]) })
    .parse(req.body);
  const event = db
    .prepare("SELECT * FROM events WHERE id=?")
    .get(req.params.id) as any;
  if (!event) {
    res.sendStatus(404);
    return;
  }
  if (!["invitation", "email"].includes(event.source)) {
    res.status(400).json({ error: "Source event is read-only" });
    return;
  }
  if (status === "confirmed" && JSON.parse(event.metadata).recurring) {
    res.status(400).json({
      error:
        "Recurring invitation expansion is not implemented. Keep this series in review; manage it in the source calendar.",
    });
    return;
  }
  const proposal = db
    .prepare("SELECT proposal_id FROM action_proposals WHERE legacy_event_id=?")
    .get(req.params.id);
  if (proposal) {
    const decision = decideProposal(String(proposal.proposal_id), {
      decision: status === "confirmed" ? "approve" : "dismiss",
    });
    res.json({ status, proposal_status: decision.status });
    return;
  }
  db.prepare("UPDATE events SET status=?,updated=? WHERE id=?").run(
    status,
    Date.now(),
    req.params.id,
  );
  enqueueCalendarPublish();
  res.json({ status });
});
app.get("/api/jobs", (_req, res) =>
  res.json(
    db
      .prepare(
        `SELECT jobs.kind,jobs.email,attempts,available,last_error,
          COALESCE(accounts.reconnect_required,0) AS reconnect_required
        FROM jobs LEFT JOIN accounts ON accounts.email=jobs.email
          AND jobs.kind IN ('gmail','microsoft','calendar','publish')
        ORDER BY available`,
      )
      .all()
      .map(({ reconnect_required, ...job }) => ({
        ...job,
        reconnectRequired: Boolean(reconnect_required),
      })),
  ),
);
app.post("/api/sync", (_req, res) => {
  schedule({ immediately: true });
  res.status(202).json({ queued: true });
});
app.post("/api/rescan-text", (_req, res) => {
  if (!config.OLLAMA_SERVICE_KEY) {
    res
      .status(503)
      .json({ error: "Configure OLLAMA_SERVICE_KEY and restart first" });
    return;
  }
  enqueue("rescan-text", "");
  res.status(202).json({
    queued: true,
    note: "Recent messages will be read again; confirmed/dismissed events are preserved",
  });
});
app.use(
  (
    error: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    if (error instanceof ProposalError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    if (error instanceof z.ZodError || error instanceof SyntaxError) {
      res.status(400).json({ error: "Invalid request" });
      return;
    }
    console.error(error instanceof Error ? error.message : "Request failed");
    res.status(500).json({ error: "Request failed; check server logs" });
  },
);
export function start() {
  const host = config.HOST === "::1" ? "[::1]" : config.HOST;
  const address = `http://${host}:${config.PORT}`;
  const server = app.listen(config.PORT, config.HOST);
  let worker: NodeJS.Timeout | undefined;
  let scheduler: NodeJS.Timeout | undefined;
  const reportWorkerError = (error: unknown) => {
    console.error(
      "Unable to run scheduled work",
      error instanceof Error ? error.name : "Unknown error",
    );
  };
  const stop = () => {
    clearInterval(worker);
    clearInterval(scheduler);
    server.close();
  };
  server.once("listening", () => {
    try {
      recoverExecutions();
      recoverChat();
      db.prepare("UPDATE jobs SET locked=0").run();
      db.prepare("DELETE FROM jobs WHERE kind='renew'").run();
      schedule();
      scheduleIndex();
    } catch (error) {
      reportWorkerError(error);
      process.exitCode = 1;
      stop();
      return;
    }
    worker = setInterval(() => {
      void work("mail").catch(reportWorkerError);
      void work("calendar").catch(reportWorkerError);
      void work("action").catch(reportWorkerError);
      void work("inference").catch(reportWorkerError);
      void work("index").catch(reportWorkerError);
    }, 1000);
    scheduler = setInterval(() => {
      try {
        schedule();
        scheduleIndex();
      } catch (error) {
        reportWorkerError(error);
      }
    }, config.POLL_INTERVAL_SECONDS * 1000);
    process.on("SIGTERM", stop);
    process.on("SIGINT", stop);
    server.once("close", () => {
      clearInterval(worker);
      clearInterval(scheduler);
      process.off("SIGTERM", stop);
      process.off("SIGINT", stop);
    });
    console.log(
      `Assistant listening at ${address}; polling every ${config.POLL_INTERVAL_SECONDS}s`,
    );
  });
  server.once("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EADDRINUSE") {
      console.error(
        `Cannot start on ${address}. Stop the existing backend before switching between start and dev.`,
      );
    } else
      console.error(
        `Cannot listen on ${address} (${error.code || error.name}).`,
      );
    process.exitCode = 1;
  });
  return server;
}
function scheduleIndex() {
  for (const email of accountProviders.keys())
    if (
      config.OLLAMA_SERVICE_KEY &&
      db
        .prepare(
          "SELECT 1 FROM email_messages WHERE account_email=? AND subject<>'Verification notice' LIMIT 1",
        )
        .get(email)
    )
      enqueue("rag-feedback", email);
}
