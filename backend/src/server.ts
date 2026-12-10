import express from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { accountProviders, config, extractorOrigin } from "./config.js";
import { account, db, enqueue, enqueueCalendarPublish } from "./store.js";
import { authUrl, connect, provider } from "./providers.js";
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
app.get("/api/status", async (_req, res) => {
  const local = { pollIntervalSeconds: config.POLL_INTERVAL_SECONDS };
  if (!config.OLLAMA_SERVICE_KEY) {
    res.json({ ...local, extractor: { status: "disabled" } });
    return;
  }
  try {
    const upstream = await fetch(new URL("/ready", extractorOrigin), {
      redirect: "error",
      signal: AbortSignal.timeout(4000),
    });
    const extractor = z
      .object({
        status: z.enum(["ready", "model-missing", "ollama-unavailable"]),
        model: z.string().max(200),
      })
      .parse(await upstream.json());
    res.json({ ...local, extractor });
  } catch {
    res.json({ ...local, extractor: { status: "unavailable" } });
  }
});
app.get("/api/accounts", (_req, res) =>
  res.json(
    Array.from(accountProviders, ([email, service]) => ({
      email,
      provider: service,
      connected: !!account(email),
    })),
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
  await connect(row.email, req.query.code);
  enqueue(provider(row.email) === "google" ? "gmail" : "microsoft", row.email);
  if (provider(row.email) === "google") enqueue("calendar", row.email);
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
        "SELECT kind,email,attempts,available,last_error FROM jobs ORDER BY available",
      )
      .all(),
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
      db.prepare("UPDATE jobs SET locked=0").run();
      db.prepare("DELETE FROM jobs WHERE kind='renew'").run();
      schedule();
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
    }, 1000);
    scheduler = setInterval(() => {
      try {
        schedule();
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
