import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { request } from "node:http";
import { OAuth2Client } from "google-auth-library";
const dir = mkdtempSync(join(tmpdir(), "assistant-test-"));
process.env.DOTENV_CONFIG_PATH = join(dir, ".env");
process.env.PERSONAL_CONTEXT_PATH = join(dir, "personal-context.json");
writeFileSync(process.env.PERSONAL_CONTEXT_PATH, "{}");
process.env.GOOGLE_ACCOUNTS = "calendar@example.com";
process.env.GOOGLE_CLIENT_ID = "";
process.env.GOOGLE_CLIENT_SECRET = "";
process.env.GMAIL_ALLOW_PERMANENT_DELETE = "0";
process.env.MICROSOFT_ACCOUNTS = "outlook@example.org";
process.env.GOOGLE_TARGET_ACCOUNT = "calendar@example.com";
process.env.DATABASE_PATH = join(dir, "test.sqlite");
process.env.TOKEN_ENCRYPTION_KEY = "ab".repeat(32);
process.env.POLL_INTERVAL_SECONDS = "60";
process.env.OLLAMA_SERVICE_KEY = "s".repeat(32);
process.env.HOST = "127.0.0.1";
process.env.PUBLIC_BASE_URL = "http://localhost:3000";
const { app } = await import("../src/server.js");
const { db, seal, unseal, saveEvent, enqueue } =
  await import("../src/store.js");
const { meals } = await import("../src/meals.js");
const { invitations } = await import("../src/extract.js");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const address = server.address() as { port: number };
const base = `http://127.0.0.1:${address.port}`;
after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  db.close();
  rmSync(dir, { recursive: true, force: true });
});
test("tokens round-trip and tampering is rejected", () => {
  const ciphertext = seal({ refresh_token: "secret" });
  assert.deepEqual(unseal(ciphertext), { refresh_token: "secret" });
  const bytes = Buffer.from(ciphertext, "base64");
  bytes[30] ^= 1;
  assert.throws(() => unseal(bytes.toString("base64")));
});
test("seven days contain 21 meals at correct India-local times", () => {
  const events = meals(
    "2026-11-23T00:00:00+05:30",
    "2026-11-30T00:00:00+05:30",
  );
  assert.equal(events.length, 21);
  assert.equal(events[0].start, "2026-11-23T07:30:00.000+05:30");
  assert.equal(events[1].end, "2026-11-23T14:00:00.000+05:30");
  assert.equal(events[2].start, "2026-11-23T19:30:00.000+05:30");
  assert.ok(events[0].items.includes("Aloo paratha"));
  assert.ok(events[20].items.includes("Veg biryani/Chicken biryani"));
});
const ics = (method = "REQUEST", extra = "") =>
  `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\nMETHOD:${method}\r\nBEGIN:VEVENT\r\nUID:meeting-1\r\nDTSTART:20261201T090000Z\r\nDTEND:20261201T100000Z\r\nSUMMARY:Project review\r\n${extra}END:VEVENT\r\nEND:VCALENDAR`;
test("invitation updates and cancellation share stable identity; recurring goes to review", () => {
  const first = invitations(ics(), "test@example.com", "m1")[0];
  const cancel = invitations(ics("CANCEL"), "test@example.com", "m2")[0];
  assert.equal(first.id, cancel.id);
  assert.equal(cancel.status, "cancelled");
  assert.equal(first.start, "2026-12-01T09:00:00.000Z");
  assert.equal(
    invitations(
      ics("REQUEST", "RRULE:FREQ=WEEKLY\r\n"),
      "test@example.com",
      "m3",
    )[0].status,
    "review",
  );
});
test("loopback API opens without credentials and rejects invalid dates", async () => {
  const accounts = await fetch(base + "/api/accounts");
  assert.equal(accounts.status, 200);
  assert.equal(accounts.headers.get("cache-control"), "no-store");
  assert.deepEqual(await accounts.json(), [
    {
      email: "calendar@example.com",
      provider: "google",
      connected: false,
      reconnectRequired: false,
      gmailPermissionsUpdateRequired: false,
    },
    {
      email: "outlook@example.org",
      provider: "microsoft",
      connected: false,
      reconnectRequired: false,
      gmailPermissionsUpdateRequired: false,
    },
  ]);
  for (const from of ["bad", "ISO"]) {
    const invalid = await fetch(
      base + "/api/events?from=" + from + "&to=" + from,
    );
    assert.equal(invalid.status, 400);
    assert.match((await invalid.json()).error, /placeholder/);
  }
  const query = new URLSearchParams({
    from: "2026-11-23T00:00:00+05:30",
    to: "2026-11-24T00:00:00+05:30",
  });
  const events = await fetch(base + "/api/events?" + query);
  assert.equal(events.status, 200);
  assert.equal((await events.json()).events.length, 3);
});
test("loopback API blocks other browser origins and non-loopback host names", async () => {
  const path = base + "/api/sync";
  const post = (headers: Record<string, string>) =>
    new Promise<number | undefined>((resolve, reject) => {
      const req = request(path, { method: "POST", headers }, (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      req.on("error", reject);
      req.end();
    });
  assert.equal(await post({ Origin: "https://example.invalid" }), 403);
  assert.equal(
    await post({
      Origin: "http://localhost:9876",
      "Sec-Fetch-Site": "same-site",
    }),
    403,
  );
  assert.equal(await post({ "Sec-Fetch-Site": "cross-site" }), 403);
  assert.equal(await post({ Host: "example.invalid" }), 403);
  assert.equal(
    await post({ Origin: base, "Sec-Fetch-Site": "same-origin" }),
    202,
  );
  assert.equal(
    await post({
      Host: "localhost:5173",
      Origin: "http://localhost:5173",
      "Sec-Fetch-Site": "same-origin",
    }),
    202,
  );
});
test("events helper loads the local week and encodes timezone offsets", async () => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      "scripts/events.mjs",
      "2026-11-23T00:00:00+05:30",
      "2026-11-24T00:00:00+05:30",
    ],
    { env: { ...process.env, PUBLIC_BASE_URL: base } },
  );
  const data = JSON.parse(stdout);
  assert.equal(data.timezone, "Asia/Kolkata");
  assert.equal(data.events.length, 3);
});
test("local helpers use the server bind address and explain connection failures", async () => {
  const { localApiUrl, localFetch } = await import("../scripts/local-api.mjs");
  assert.equal(
    localApiUrl(
      { PUBLIC_BASE_URL: "http://localhost:3000", HOST: "127.0.0.1" },
      "/api/events",
    ).origin,
    "http://127.0.0.1:3000",
  );
  assert.equal(
    localApiUrl(
      { PUBLIC_BASE_URL: "http://localhost:3000", HOST: "::1" },
      "/api/events",
    ).origin,
    "http://[::1]:3000",
  );
  assert.throws(
    () =>
      localApiUrl({ PUBLIC_BASE_URL: "https://example.com" }, "/api/events"),
    /local HTTP/,
  );
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
  };
  try {
    await assert.rejects(
      localFetch(new URL("http://127.0.0.1:3000/api/events"), {}),
      /Cannot reach.*ECONNREFUSED.*npm run dev/,
    );
  } finally {
    globalThis.fetch = original;
  }
});
test("local mode advertises polling and exposes no webhook routes", async () => {
  const health = await (await fetch(`${base}/health`)).json();
  assert.deepEqual(health, {
    status: "ok",
    mode: "polling",
    pollIntervalSeconds: 60,
  });
  for (const path of [
    "gmail",
    "google-calendar",
    "microsoft",
    "microsoft/lifecycle",
  ]) {
    assert.equal(
      (await fetch(`${base}/webhooks/${path}`, { method: "POST" })).status,
      404,
    );
  }
});
test("stale invitation cannot replace a newer cancellation; same UID deduplicates accounts", () => {
  const current = invitations(
    ics("CANCEL", "SEQUENCE:2\r\n"),
    "a@example.com",
    "m1",
  )[0];
  saveEvent(current);
  const stale = invitations(
    ics("REQUEST", "SEQUENCE:1\r\n"),
    "b@example.com",
    "m2",
  )[0];
  assert.equal(stale.id, current.id);
  saveEvent(stale);
  assert.equal(
    (db.prepare("SELECT status FROM events WHERE id=?").get(current.id) as any)
      .status,
    "cancelled",
  );
});
test("rescanning text cannot undo a confirmed suggestion", () => {
  const candidate = {
    id: "text-test",
    account: "test@example.com",
    source: "email",
    source_id: "m1",
    title: "Exam",
    start: "2026-12-05T09:00:00Z",
    end: "2026-12-05T10:00:00Z",
    status: "review",
    description: "Exam Friday",
  };
  saveEvent({ ...candidate, status: "confirmed" });
  saveEvent({ ...candidate, id: "dismissed-text-test", status: "dismissed" });
  for (const [id, status] of [
    [candidate.id, "confirmed"],
    ["dismissed-text-test", "dismissed"],
  ]) {
    saveEvent({
      ...candidate,
      id,
      title: "New title",
      start: "2026-12-06T09:00:00Z",
      end: "2026-12-06T10:00:00Z",
    });
    const saved = db
      .prepare("SELECT status,title,start FROM events WHERE id=?")
      .get(id);
    assert.equal(saved?.status, status);
    assert.equal(saved?.title, candidate.title);
    assert.equal(saved?.start, candidate.start);
  }
});
test("all-day invitations use local midnight and RSVP replies are ignored", () => {
  const allDay = ics()
    .replace("DTSTART:20261201T090000Z", "DTSTART;VALUE=DATE:20261201")
    .replace("DTEND:20261201T100000Z", "DTEND;VALUE=DATE:20261202");
  const e = invitations(allDay, "a@example.com", "m1")[0];
  assert.equal(e.start, "2026-11-30T18:30:00.000Z");
  assert.equal(JSON.parse(e.metadata!).allDay, true);
  assert.deepEqual(invitations(ics("REPLY"), "a@example.com", "m2"), []);
});
test("Outlook sync follows nested folders and paginated delta, ingests MIME and handles cancellation", async () => {
  const { syncMicrosoft } = await import("../src/sync.js");
  const email = "outlook@example.org";
  db.prepare("INSERT INTO accounts(email,tokens) VALUES(?,?)").run(
    email,
    seal({
      access_token: "fake",
      refresh_token: "fake",
      expiry_date: Date.now() + 3600000,
    }),
  );
  const original = globalThis.fetch;
  let cancelling = false;
  const calls: string[] = [];
  globalThis.fetch = async (input: any) => {
    const url = String(input);
    calls.push(url);
    const json = (data: any) =>
      new Response(JSON.stringify(data), {
        headers: { "Content-Type": "application/json" },
      });
    if (
      url.includes("/messages/mail-1/$value") ||
      url.includes("/messages/mail-2/$value")
    )
      return new Response(
        `From: organizer@example.com\r\nTo: ${email}\r\nSubject: Meeting\r\nMIME-Version: 1.0\r\nContent-Type: text/calendar; charset=utf-8; method=${cancelling ? "CANCEL" : "REQUEST"}\r\n\r\n${ics(cancelling ? "CANCEL" : "REQUEST", `SEQUENCE:${cancelling ? 4 : 3}\r\n`)}`,
      );
    if (url.includes("/childFolders"))
      return json({ value: [{ id: "nested", childFolderCount: 0 }] });
    if (url.includes("/mailFolders?"))
      return json({ value: [{ id: "inbox", childFolderCount: 1 }] });
    if (url.includes("/mailFolders/inbox/messages/delta"))
      return json({
        value: [],
        "@odata.deltaLink": "https://graph.microsoft.com/v1.0/delta/inbox",
      });
    if (url.includes("/mailFolders/inbox/messages/mail-"))
      return new Response(null, { status: 404 }); // These fixtures belong to the nested folder.
    if (url.endsWith("/delta/inbox"))
      return json({ value: [], "@odata.deltaLink": url });
    if (url.includes("/mailFolders/nested/messages/delta"))
      return json({
        value: [],
        "@odata.nextLink": "https://graph.microsoft.com/v1.0/delta/nested",
      });
    if (url.endsWith("/delta/nested"))
      return json({
        value: [
          {
            id: cancelling ? "mail-2" : "mail-1",
            receivedDateTime: new Date().toISOString(),
          },
        ],
        "@odata.deltaLink": url,
      });
    throw new Error(`Unexpected URL ${url}`);
  };
  try {
    await syncMicrosoft(email);
    const id = invitations(ics(), email, "")[0].id;
    assert.equal(
      (db.prepare("SELECT status FROM events WHERE id=?").get(id) as any)
        .status,
      "confirmed",
    );
    assert.ok(calls.some((c) => c.includes("/childFolders")));
    cancelling = true;
    await syncMicrosoft(email);
    assert.equal(
      (db.prepare("SELECT status FROM events WHERE id=?").get(id) as any)
        .status,
      "cancelled",
    );
  } finally {
    globalThis.fetch = original;
  }
});
test("polling schedules both providers and calendars without webhook renewal", async () => {
  const { schedule, work } = await import("../src/sync.js");
  db.prepare("INSERT INTO accounts(email,tokens) VALUES(?,?)").run(
    "calendar@example.com",
    seal({ access_token: "fake", expiry_date: Date.now() + 3600000 }),
  );
  db.prepare("DELETE FROM jobs").run();
  schedule();
  const jobs = db.prepare("SELECT kind,email FROM jobs").all() as any[];
  assert.ok(
    jobs.some((j) => j.kind === "gmail" && j.email === "calendar@example.com"),
  );
  assert.ok(
    jobs.some(
      (j) => j.kind === "calendar" && j.email === "calendar@example.com",
    ),
  );
  assert.ok(
    jobs.some(
      (j) => j.kind === "microsoft" && j.email === "outlook@example.org",
    ),
  );
  assert.ok(jobs.some((j) => j.kind === "publish"));
  assert.ok(!jobs.some((j) => j.kind === "renew"));
  db.prepare("DELETE FROM jobs").run();
  enqueue("renew", "calendar@example.com");
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("Legacy renewal must not call any provider");
  };
  try {
    await work();
    assert.equal(
      (db.prepare("SELECT count(*) AS n FROM jobs").get() as any).n,
      0,
    );
  } finally {
    globalThis.fetch = original;
  }
});
test("Gmail polling advances history without rereading processed messages", async () => {
  const { syncGmail } = await import("../src/sync.js");
  const email = "calendar@example.com";
  db.prepare("UPDATE accounts SET history='100' WHERE email=?").run(email);
  db.prepare("INSERT INTO messages VALUES(?,?)").run(email, "seen-mail");
  const original = globalThis.fetch;
  globalThis.fetch = async (input: any) => {
    const url = String(input);
    assert.ok(url.includes("/gmail/v1/users/me/history?"));
    assert.equal(new URL(url).searchParams.get("startHistoryId"), "100");
    return Response.json({
      historyId: "101",
      history: [{ messagesAdded: [{ message: { id: "seen-mail" } }] }],
    });
  };
  try {
    await syncGmail(email);
    assert.equal(
      (
        db
          .prepare("SELECT history FROM accounts WHERE email=?")
          .get(email) as any
      ).history,
      "101",
    );
  } finally {
    globalThis.fetch = original;
  }
});
test("Gmail retries a rejected fresh history cursor through the job queue", async () => {
  const { syncGmail } = await import("../src/sync.js");
  const email = "calendar@example.com";
  db.prepare("UPDATE accounts SET history='expired' WHERE email=?").run(email);
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    const path = url.pathname.split("/").at(-1)!;
    calls.push(path);
    if (path === "profile") return Response.json({ historyId: "fresh" });
    if (path === "messages") return Response.json({ messages: [] });
    return new Response(null, { status: 404 });
  };
  try {
    await assert.rejects(syncGmail(email), /404/);
    assert.deepEqual(calls, ["history", "profile", "messages", "history"]);
    assert.equal(
      db.prepare("SELECT history FROM accounts WHERE email=?").get(email)
        ?.history,
      null,
    );
  } finally {
    globalThis.fetch = original;
  }
});
test("failed jobs retain durable retry state with backoff", async () => {
  const { work } = await import("../src/sync.js");
  db.prepare("DELETE FROM jobs").run();
  enqueue("invalid-job", "test@example.com");
  const before = Date.now();
  await work();
  const job = db.prepare("SELECT * FROM jobs").get() as any;
  assert.equal(job.attempts, 1);
  assert.equal(job.locked, 0);
  assert.ok(job.available > before);
  assert.equal(job.last_error, "Unknown job type");
});
test("calendar sync proceeds while a text rescan waits for Ollama", async () => {
  const { work } = await import("../src/sync.js");
  const email = "calendar@example.com";
  db.prepare("DELETE FROM jobs").run();
  db.prepare("INSERT INTO messages VALUES(?,?)").run(email, "previous");
  db.prepare("INSERT INTO settings VALUES(?,?)").run("delta:example", "cursor");
  enqueue("rescan-text", "");
  enqueue("calendar", email);
  const original = globalThis.fetch;
  const readiness = Promise.withResolvers<Response>();
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname === "/ready") return readiness.promise;
    assert.equal(url.pathname, "/calendar/v3/calendars/primary/events");
    return Response.json({ items: [] });
  };
  const job = work("mail");
  try {
    await work("calendar");
    assert.equal(
      db.prepare("SELECT 1 FROM jobs WHERE kind='calendar'").get(),
      undefined,
    );
    assert.ok(db.prepare("SELECT 1 FROM messages WHERE id='previous'").get());
    readiness.resolve(new Response(null, { status: 503 }));
    await job;
    assert.equal(
      db.prepare("SELECT attempts FROM jobs WHERE kind='rescan-text'").get()
        ?.attempts,
      1,
    );
    assert.ok(
      db.prepare("SELECT 1 FROM settings WHERE key='delta:example'").get(),
    );

    db.prepare("UPDATE jobs SET available=0 WHERE kind='rescan-text'").run();
    globalThis.fetch = async () => Response.json({ status: "ready" });
    await work("mail");
    assert.equal(
      db.prepare("SELECT 1 FROM messages WHERE id='previous'").get(),
      undefined,
    );
    assert.equal(
      db.prepare("SELECT 1 FROM settings WHERE key='delta:example'").get(),
      undefined,
    );
    assert.equal(
      db.prepare("SELECT history FROM accounts WHERE email=?").get(email)
        ?.history,
      null,
    );
    assert.equal(
      db.prepare("SELECT status FROM events WHERE id='text-test'").get()
        ?.status,
      "confirmed",
    );
  } finally {
    readiness.resolve(new Response(null, { status: 503 }));
    await job;
    globalThis.fetch = original;
  }
});

test("Ollama selects the strongest local chat model and saves an installed override", async (t) => {
  const { generationModels, selectGenerationModel } =
    await import("../src/ollama-models.js");
  const realFetch = globalThis.fetch;
  let models = [
    {
      name: "small:latest",
      details: { parameter_size: "4B" },
      capabilities: ["completion"],
    },
    {
      name: "embeddings:latest",
      details: { parameter_size: "100B" },
      capabilities: ["embedding"],
    },
    { name: "remote:cloud", capabilities: ["completion"] },
    { name: "large:latest", details: { parameter_size: "14B" } },
  ];
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const target = new URL(String(input));
    if (target.pathname === "/api/tags") return Response.json({ models });
    if (target.pathname === "/api/show") {
      assert.deepEqual(JSON.parse(String(init?.body)), {
        model: "large:latest",
      });
      return Response.json({ capabilities: ["completion"] });
    }
    if (target.pathname !== "/ready") return realFetch(input, init);
    const available = await generationModels(target);
    return Response.json({
      status: available.length ? "ready" : "model-missing",
      models: available,
      model: selectGenerationModel(
        available,
        new Headers(init?.headers).get("X-Ollama-Model") ?? undefined,
      ),
    });
  });
  const getStatus = async () =>
    (await (await fetch(base + "/api/status")).json()).extractor;
  const choose = (model: string | null) =>
    fetch(base + "/api/ollama/model", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model }),
    });
  assert.deepEqual(await getStatus(), {
    status: "ready",
    model: "large:latest",
    models: ["large:latest", "small:latest"],
    preferredModel: null,
  });
  assert.equal((await choose("embeddings:latest")).status, 400);
  assert.equal((await choose("small:latest")).status, 200);
  assert.equal((await getStatus()).model, "small:latest");
  models = models.filter(({ name }) => name !== "small:latest");
  assert.equal((await getStatus()).model, "large:latest");
  assert.equal((await getStatus()).preferredModel, "small:latest");
  assert.equal((await choose(null)).status, 200);
  assert.equal((await getStatus()).preferredModel, null);
  models = [];
  assert.equal((await getStatus()).status, "model-missing");
});

test("backend exposes the API, health and OAuth callbacks", async () => {
  for (const path of ["/", "/dashboard/"]) {
    assert.equal(
      (await fetch(base + path, { redirect: "manual" })).status,
      404,
    );
  }
  assert.equal((await fetch(base + "/health")).status, 200);
  assert.equal((await fetch(base + "/api/accounts")).status, 200);
  assert.equal((await fetch(base + "/oauth/google/callback")).status, 400);
});

test("rejected Google refresh pauses pending work until fresh Gmail consent", async (t) => {
  const { config } = await import("../src/config.js");
  const { schedule, work } = await import("../src/sync.js");
  config.GOOGLE_CLIENT_ID = "test-client";
  config.GOOGLE_CLIENT_SECRET = "test-secret";
  t.after(() => {
    config.GOOGLE_CLIENT_ID = "";
    config.GOOGLE_CLIENT_SECRET = "";
  });
  const email = "calendar@example.com";
  const gmailRead = "https://www.googleapis.com/auth/gmail.readonly";
  const gmailWrite = "https://www.googleapis.com/auth/gmail.modify";
  const originalTokens = seal({
    refresh_token: "original-refresh-token",
    scope: gmailRead,
  });
  db.prepare("DELETE FROM jobs").run();
  db.prepare("DELETE FROM accounts WHERE email<>?").run(email);
  db.prepare("UPDATE accounts SET tokens=?,history=? WHERE email=?").run(
    originalTokens,
    "saved-cursor",
    email,
  );
  let oauthError = "temporarily_unavailable";
  const refresh = t.mock.method(
    OAuth2Client.prototype,
    "getAccessToken",
    async () => {
      throw Object.assign(new Error(oauthError), {
        response: { data: { error: oauthError } },
      });
    },
  );
  const readAccounts = async () =>
    (await (await fetch(base + "/api/accounts")).json()).find(
      (item: { email: string }) => item.email === email,
    );
  const readJobs = async () => (await fetch(base + "/api/jobs")).json();
  const authorize = async () => {
    const response = await fetch(
      base + "/api/accounts/" + encodeURIComponent(email) + "/connect",
      { method: "POST" },
    );
    assert.equal(response.status, 200);
    const url = new URL((await response.json()).url);
    assert.equal(url.searchParams.get("prompt"), "consent");
    assert.equal(url.searchParams.get("access_type"), "offline");
    const scopes = url.searchParams.get("scope")?.split(" ");
    assert.ok(scopes?.includes(gmailWrite));
    assert.ok(!scopes.includes(gmailRead));
    return fetch(
      base +
        "/oauth/google/callback?" +
        new URLSearchParams({
          state: url.searchParams.get("state")!,
          code: "test-code",
        }),
    );
  };

  schedule();
  await work("mail");
  const gmailJob = (await readJobs()).find(
    (job: { kind: string }) => job.kind === "gmail",
  );
  assert.equal(gmailJob.attempts, 1);
  assert.equal(gmailJob.reconnectRequired, false);
  assert.equal((await readAccounts()).gmailPermissionsUpdateRequired, true);

  oauthError = "invalid_grant";
  schedule({ immediately: true });
  await work("mail");
  assert.deepEqual(await readAccounts(), {
    email,
    provider: "google",
    connected: false,
    reconnectRequired: true,
    gmailPermissionsUpdateRequired: false,
  });
  const paused = await readJobs();
  assert.deepEqual(paused.map((job: { kind: string }) => job.kind).sort(), [
    "calendar",
    "gmail",
    "publish",
  ]);
  assert.ok(
    paused.every(
      (job: { reconnectRequired: boolean }) => job.reconnectRequired,
    ),
  );
  schedule({ immediately: true });
  await work("mail");
  await work("calendar");
  assert.equal(refresh.mock.callCount(), 2);

  let accessScope = gmailRead;
  let refreshToken: string | undefined = "new-refresh-token";
  t.mock.method(OAuth2Client.prototype, "verifyIdToken", async () => ({
    getPayload: () => ({ email, email_verified: true }),
  }));
  t.mock.method(OAuth2Client.prototype, "getToken", async () => ({
    tokens: {
      access_token: "new-access-token",
      expires_in: 3600,
      expiry_date: Date.now() + 3600000,
      id_token: "verified-in-test",
      refresh_token: refreshToken,
    },
  }));
  t.mock.method(OAuth2Client.prototype, "getTokenInfo", async () => ({
    scopes: [accessScope],
  }));
  const missingScope = await authorize();
  assert.equal(missingScope.status, 400);
  assert.match(
    await missingScope.text(),
    /grant the requested Gmail permissions/,
  );
  accessScope = gmailWrite;
  refreshToken = undefined;
  const missingRefresh = await authorize();
  assert.equal(missingRefresh.status, 400);
  assert.match(await missingRefresh.text(), /Offline access was not granted/);
  assert.equal(
    db.prepare("SELECT tokens FROM accounts WHERE email=?").get(email)?.tokens,
    originalTokens,
  );
  assert.equal((await readAccounts()).reconnectRequired, true);

  refreshToken = "new-refresh-token";
  assert.equal((await authorize()).status, 200);
  assert.deepEqual(await readAccounts(), {
    email,
    provider: "google",
    connected: true,
    reconnectRequired: false,
    gmailPermissionsUpdateRequired: false,
  });
  const resumed = await readJobs();
  assert.equal(resumed.length, 3);
  for (const job of resumed) {
    assert.equal(job.reconnectRequired, false);
    assert.equal(job.attempts, 0);
    assert.equal(job.last_error, null);
    assert.ok(job.available <= Date.now());
  }
  assert.equal(
    db.prepare("SELECT history FROM accounts WHERE email=?").get(email)
      ?.history,
    "saved-cursor",
  );
  refresh.mock.restore();
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(String(input));
    assert.equal(url.pathname, "/gmail/v1/users/me/history");
    assert.equal(url.searchParams.get("startHistoryId"), "saved-cursor");
    return Response.json({ historyId: "next-cursor" });
  });
  await work("mail");
  assert.equal(
    db.prepare("SELECT history FROM accounts WHERE email=?").get(email)
      ?.history,
    "next-cursor",
  );
});
