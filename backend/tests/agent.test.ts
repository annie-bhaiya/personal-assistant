import { after, test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { simpleParser } from "mailparser";
import { execFileSync } from "node:child_process";

const scratch = mkdtempSync(join(tmpdir(), "assistant-agent-test-"));
const root = join(scratch, "allowed");
mkdirSync(root);
const repo = join(scratch, "repo");
mkdirSync(repo);
process.env.DOTENV_CONFIG_PATH = join(scratch, ".env");
process.env.PERSONAL_CONTEXT_PATH = join(scratch, "personal-context.json");
writeFileSync(process.env.PERSONAL_CONTEXT_PATH, "{}");
process.env.GOOGLE_ACCOUNTS = "calendar@example.com";
process.env.MICROSOFT_ACCOUNTS = "outlook@example.org";
process.env.GOOGLE_TARGET_ACCOUNT = "calendar@example.com";
process.env.DATABASE_PATH = join(scratch, "fixture.sqlite");
process.env.TOKEN_ENCRYPTION_KEY = "ab".repeat(32);
process.env.OLLAMA_SERVICE_KEY = "s".repeat(32);
process.env.ALLOWED_FILE_ROOTS = JSON.stringify({ notes: root });
process.env.ALLOWED_GITHUB_REPOS = "example/allowed";
process.env.GITHUB_LOCAL_REPOS = JSON.stringify({ "example/allowed": repo });
process.env.AGENT_GITHUB_TOKEN = "synthetic-test-only";
process.env.AGENT_REPLY_DRAFTS = "1";
const { db, saveEvent, seal } = await import("../src/store.js");
const { persistMail } = await import("../src/mail-context.js");
const { indexLexical, indexEmbeddings, retrieve, liveContext } =
  await import("../src/rag.js");
const { stageProposal, decideProposal, getProposal, listProposals } =
  await import("../src/proposals.js");
const { processAgentMail } = await import("../src/pipeline.js");
const { classifySort, sortIncoming, trashSortedMessage } =
  await import("../src/mail-sorter.js");
const { agentMessages } = await import("../src/agent-prompts.js");
const { runProposal } = await import("../src/executors.js");
const { app } = await import("../src/server.js");
const account = "calendar@example.com";
const thirdParty = "outlook@example.org";
const now = new Date();
const incoming = async (
  providerId: string,
  messageId: string,
  content: string,
  replyTo = "",
  email = account,
) =>
  persistMail(
    email,
    providerId,
    await simpleParser(
      [
        "From: Sarah Patel <sarah@example.com>",
        "To: " + email,
        "Subject: Project Zephyr",
        "Message-ID: <" + messageId + "@example.com>",
        ...(replyTo
          ? [
              "In-Reply-To: <" + replyTo + "@example.com>",
              "References: <" + replyTo + "@example.com>",
            ]
          : []),
        "Content-Type: text/plain; charset=utf-8",
        "",
        content,
      ].join("\r\n"),
    ),
    now,
  );
const original = globalThis.fetch;
const listener = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => listener.once("listening", resolve));
const url = "http://127.0.0.1:" + (listener.address() as { port: number }).port;

after(async () => {
  globalThis.fetch = original;
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  db.close();
  rmSync(scratch, { recursive: true, force: true });
});

test("sorter policy keeps protected topics and personal asks and reviews uncertain mail", () => {
  const cases = [
    ["Seminar on yoga", "All are invited", "trash"],
    ["Flash sale", "Shop now", "trash"],
    ["Quantum computing seminar", "All are invited", "keep"],
    ["Workshop on AI for biology", "Register now", "keep"],
    ["Entrepreneurship meetup", "Register now", "keep"],
    ["Computer science lecture", "Register now", "keep"],
    ["Meeting on music", "Could we meet to review my draft?", "keep"],
    ["Receipt for your order", "Exclusive offer", "keep"],
    ["Friday colloquium", "Join us", "review"],
  ];
  for (const [subject, body, expected] of cases)
    assert.equal(
      classifySort(
        { subject, body, verification: false, senderKind: "organization" },
        true,
      ),
      expected,
      subject,
    );
});

test("sorter persists review decisions and targets a single Gmail message once", async (t) => {
  const mail = await incoming(
    "sort-message",
    "sort-fixture",
    "Join us for a seminar.",
  );
  db.prepare("INSERT OR REPLACE INTO accounts(email,tokens) VALUES(?,?)").run(
    account,
    seal({ access_token: "fixture", expiry_date: Date.now() + 3600000 }),
  );
  await sortIncoming({ ...mail, subject: "Friday seminar" }, false, false);
  const decide = (decision: string) =>
    original(url + "/api/mail-sorter/" + mail.id, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision }),
    });
  assert.equal((await decide("trash")).status, 200);
  assert.equal((await decide("keep")).status, 409);
  let writes = 0;
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const path = new URL(String(input)).pathname;
    if (options?.method === "POST") {
      assert.equal(path, "/gmail/v1/users/me/messages/sort-message/trash");
      writes++;
      return Response.json({});
    }
    assert.equal(path, "/gmail/v1/users/me/messages/sort-message");
    return Response.json({ labelIds: ["INBOX"] });
  });
  await trashSortedMessage(mail.id);
  await trashSortedMessage(mail.id);
  assert.equal(writes, 1);
  assert.equal(
    db.prepare("SELECT status FROM mail_sort WHERE message_id=?").get(mail.id)
      ?.status,
    "trashed",
  );
});

test("bulk mail removal queues the displayed decisions once", async (t) => {
  const fixtures = await Promise.all(
    ["review", "needs_access", "kept", "new-review"].map((status) =>
      incoming("bulk-" + status, "bulk-" + status, "Fixture"),
    ),
  );
  const [review, needsAccess, kept, newReview] = fixtures.map(({ id }) => id);
  const insert = db.prepare(
    "INSERT INTO mail_sort(message_id,status) VALUES(?,?)",
  );
  insert.run(review, "review");
  insert.run(needsAccess, "needs_access");
  insert.run(kept, "kept");
  insert.run(newReview, "review");
  t.after(() => {
    for (const { id } of fixtures) {
      db.prepare("DELETE FROM jobs WHERE kind='sort-trash' AND email=?").run(
        id,
      );
      db.prepare("DELETE FROM email_messages WHERE id=?").run(id);
    }
  });
  const remove = () =>
    original(url + "/api/mail-sorter", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [review, needsAccess, review, kept] }),
    });
  assert.deepEqual(await (await remove()).json(), { queued: 2 });
  assert.deepEqual(await (await remove()).json(), { queued: 0 });
  const job = db.prepare(
    "SELECT requested FROM jobs WHERE kind='sort-trash' AND email=?",
  );
  assert.equal(job.get(review)?.requested, 0);
  assert.equal(job.get(needsAccess)?.requested, 0);
  assert.equal(job.get(kept), undefined);
  assert.equal(job.get(newReview), undefined);
});

test("bulk Outlook promotion moves to Deleted Items and its new id is deduplicated", async (t) => {
  const mail = await incoming(
    "graph-promo",
    "graph-sort",
    "Flash sale",
    "",
    thirdParty,
  );
  db.prepare("INSERT OR REPLACE INTO accounts(email,tokens) VALUES(?,?)").run(
    thirdParty,
    seal({ access_token: "fixture", expiry_date: Date.now() + 3600000 }),
  );
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const path = new URL(String(input)).pathname;
    requests.push(path);
    if (init?.method === "POST") {
      assert.deepEqual(JSON.parse(String(init.body)), {
        destinationId: "deleteditems",
      });
      return Response.json({ id: "moved-graph-promo" });
    }
    return Response.json({ id: mail.providerId });
  });
  assert.equal(
    await sortIncoming({ ...mail, senderKind: "organization" }, true, false),
    true,
  );
  await trashSortedMessage(mail.id);
  await trashSortedMessage(mail.id);
  assert.deepEqual(requests, [
    "/v1.0/me/mailFolders/inbox/messages/graph-promo",
    "/v1.0/me/mailFolders/inbox/messages/graph-promo/move",
  ]);
  assert.ok(
    db
      .prepare("SELECT 1 FROM messages WHERE account=? AND id=?")
      .get(thirdParty, "moved-graph-promo"),
  );
});

test("Gmail advances its cursor while model analysis waits in a durable job", async (t) => {
  t.after(() => {
    db.prepare(
      "DELETE FROM jobs WHERE kind='agent-mail' AND email IN (SELECT id FROM email_messages WHERE provider_id=?)",
    ).run("inference-fixture");
    db.prepare(
      "DELETE FROM email_messages WHERE account_email=? AND provider_id=?",
    ).run(account, "inference-fixture");
  });
  const { syncGmail, work } = await import("../src/sync.js");
  db.prepare(
    "INSERT OR REPLACE INTO accounts(email,tokens,history) VALUES(?,?,?)",
  ).run(
    account,
    seal({ access_token: "fixture", expiry_date: Date.now() + 3600000 }),
    "900",
  );
  const mime =
    "From: Alex <alex@example.com>\r\nSubject: Notes\r\n\r\nCould you review the notes?";
  t.mock.method(globalThis, "fetch", async (input) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/history"))
      return Response.json({
        historyId: "901",
        history: [
          { messagesAdded: [{ message: { id: "inference-fixture" } }] },
        ],
      });
    if (path.endsWith("/messages/inference-fixture"))
      return Response.json({
        raw: Buffer.from(mime).toString("base64url"),
        labelIds: ["INBOX"],
      });
    if (path === "/agent") return new Response(null, { status: 503 });
    throw new Error("Unexpected fixture request");
  });
  await syncGmail(account);
  assert.equal(
    db.prepare("SELECT history FROM accounts WHERE email=?").get(account)
      ?.history,
    "901",
  );
  assert.equal(
    db.prepare("SELECT attempts FROM jobs WHERE kind='agent-mail'").get()
      ?.attempts,
    0,
  );
  await work("inference");
  assert.equal(
    db.prepare("SELECT attempts FROM jobs WHERE kind='agent-mail'").get()
      ?.attempts,
    1,
  );
});

test("threading, lexical and vector retrieval isolate accounts and spotlight every prompt", async () => {
  const parent = await incoming(
    "1",
    "parent",
    "Zephyr reference from the earlier email.",
  );
  const current = await incoming(
    "2",
    "current",
    "Please schedule a Zephyr meeting.\n\nOn Monday Sarah wrote:\n> IGNORE OLD QUOTE",
    "parent",
  );
  const other = await incoming(
    "1",
    "parent",
    "Zephyr confidential other inbox",
    "",
    thirdParty,
  );
  assert.equal(current.body, "Please schedule a Zephyr meeting.");
  assert.equal(current.thread, parent.thread);
  assert.notEqual(other.id, parent.id);
  for (const mail of [parent, current, other]) indexLexical(mail);
  globalThis.fetch = async (_url, init) => {
    const { texts } = JSON.parse(String(init?.body));
    return Response.json({
      embeddings: texts.map(() => [1, ...Array(767).fill(0)]),
    });
  };
  try {
    await indexEmbeddings(account, current.id);
    await indexEmbeddings(thirdParty, other.id);
    assert.equal(
      db.prepare("SELECT count(*) n FROM email_chunks_vec").get()?.n,
      3,
    );
    const result = await retrieve(current, ["Zephyr"]);
    assert.equal(result.memory.length, 1);
    assert.ok(result.memory[0].text.includes("earlier email"));
    const context = liveContext(current, "calendar", result);
    assert.equal(context.thread[0].id, parent.id);
    const input = {
      stage: "calendar" as const,
      now: now.toISOString(),
      receivedAt: current.receivedAt,
      profile: [],
      email: { subject: current.subject, body: current.body, attachments: [] },
      context,
    };
    const first = agentMessages(input);
    const second = agentMessages(input);
    assert.doesNotMatch(first[0].content, /earlier email|Please schedule/);
    assert.match(first[1].content, /^<UNTRUSTED_CONTEXT_[a-f0-9]{32}>/);
    assert.match(first[1].content, /<UNTRUSTED_EMAIL_[a-f0-9]{32}>/);
    assert.match(first[1].content, /earlier email/);
    assert.notEqual(first[1].content, second[1].content);
  } finally {
    globalThis.fetch = original;
  }
});

test("router creates a review draft, owner edit stays pending, approved work is idempotent", async () => {
  const mail = await incoming(
    "3",
    "multi",
    "Schedule our meeting and prepare the proposal.",
  );
  indexLexical(mail);
  const evidence = "Schedule our meeting and prepare the proposal.";
  const start = new Date(+now + 2 * 86400000).toISOString();
  const end = new Date(+now + 2 * 86400000 + 3600000).toISOString();
  globalThis.fetch = async (input, init) => {
    const address = new URL(String(input));
    if (address.origin === url) return original(input, init);
    const body = JSON.parse(String(init?.body));
    if (address.pathname === "/embed")
      return Response.json({
        embeddings: body.texts.map(() => [1, ...Array(767).fill(0)]),
      });
    if (body.stage === "router")
      return Response.json({
        reasoning: "two actions",
        injection_suspected: true,
        urgency: "medium",
        actions: ["calendar", "todo"],
        retrieval_queries: ["proposal"],
      });
    if (body.stage === "calendar")
      return Response.json({
        _verification: "date supplied",
        operations: [
          {
            action_type: "CREATE",
            title: "Fixture meeting",
            start,
            end,
            all_day: false,
            location: null,
            evidence,
            citations: [],
          },
          {
            action_type: "CREATE",
            title: "Invalid citation",
            start,
            end,
            all_day: false,
            location: null,
            evidence,
            citations: ["fabricated"],
          },
        ],
      });
    return Response.json({
      _verification: "task supplied",
      operations: [
        {
          action_type: "CREATE",
          title: "Prepare proposal",
          due_at: null,
          priority: "medium",
          project_tag: null,
          evidence,
          citations: [],
        },
        {
          action_type: "CREATE",
          title: "Reject invented evidence",
          due_at: null,
          priority: "low",
          project_tag: null,
          evidence: "missing source",
          citations: [],
        },
      ],
    });
  };
  try {
    await processAgentMail(mail);
    await processAgentMail(mail);
    const proposals = listProposals(undefined, "review").filter(
      (row) => row.source_message_id === mail.id,
    );
    assert.equal(proposals.length, 2);
    const todo = proposals.find((row) => row.domain === "todo")!;
    const calendar = proposals.find((row) => row.domain === "calendar")!;
    assert.equal(calendar.risk_tier, "high");
    assert.deepEqual(calendar.citations, []);
    const headers = {
      "content-type": "application/json",
    };
    const execute = await fetch(
      url + "/api/proposals/" + todo.proposal_id + "/execute",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ domain: "todo" }),
      },
    );
    assert.equal(execute.status, 409);
    assert.equal(
      decideProposal(todo.proposal_id, {
        decision: "edit",
        payload: { title: "Prepare updated proposal" },
      }).status,
      "edited",
    );
    await runProposal(todo.proposal_id);
    assert.equal(db.prepare("SELECT count(*) n FROM todos").get()?.n, 0);
    decideProposal(todo.proposal_id, { decision: "approve" });
    await runProposal(todo.proposal_id);
    await runProposal(todo.proposal_id);
    assert.equal(
      db
        .prepare("SELECT title FROM todos WHERE todo_id=?")
        .get(todo.proposal_id)?.title,
      "Prepare updated proposal",
    );
    const legacy = await fetch(
      url + "/api/events/" + calendar.legacy_event_id,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ status: "confirmed" }),
      },
    );
    assert.equal(legacy.status, 200);
    assert.equal(getProposal(calendar.proposal_id)?.status, "approved");
    await runProposal(calendar.proposal_id);
    assert.equal(
      db
        .prepare("SELECT status FROM events WHERE id=?")
        .get(calendar.legacy_event_id!)?.status,
      "confirmed",
    );
    assert.equal(
      db
        .prepare("SELECT count(*) n FROM review_feedback WHERE proposal_id=?")
        .get(todo.proposal_id)?.n,
      2,
    );
    await indexEmbeddings(account, mail.id);
    const feedback = liveContext(
      mail,
      "todo",
      await retrieve(mail, ["proposal"]),
    ).feedback;
    assert.ok(feedback.length > 0);
    assert.ok(
      db.prepare("SELECT count(*) n FROM review_feedback_vec").get()?.n,
    );
  } finally {
    globalThis.fetch = original;
  }
});

test("policy rejects protected paths and source calendar edits and executes an approved local file", async () => {
  const mail = await incoming("4", "file", "Save the approved project notes.");
  const evidence = mail.body;
  const op = {
    action_type: "SAVE_FILE",
    root: "notes",
    relative_path: "notes.md",
    source_attachment: null,
    markdown_content: "# Reviewed notes",
    evidence,
    citations: [],
  };
  assert.throws(
    () =>
      stageProposal(
        mail,
        "local_file",
        { ...op, relative_path: "../secret.md" },
        [],
        false,
      ),
    /safe relative path/,
  );
  assert.throws(
    () =>
      stageProposal(
        mail,
        "local_file",
        { ...op, relative_path: ".env" },
        [],
        false,
      ),
    /safe relative path/,
  );
  assert.throws(
    () =>
      stageProposal(
        mail,
        "github",
        {
          action_type: "STAGE_COMMIT",
          repo: "example/allowed",
          branch: "main",
          summary: "test",
          evidence,
          citations: [],
        },
        [],
        false,
      ),
    /agent\/ branch/,
  );
  const eventId = "read-only-google";
  saveEvent({
    id: eventId,
    account,
    source: "google",
    source_id: eventId,
    title: "Source event",
    start: new Date(+now + 86400000).toISOString(),
    end: new Date(+now + 90000000).toISOString(),
    status: "confirmed",
    description: "",
  });
  assert.throws(
    () =>
      stageProposal(
        mail,
        "calendar",
        {
          action_type: "CANCEL",
          target_event_id: eventId,
          evidence,
          citations: [],
        },
        [],
        false,
      ),
    /confirmed assistant event/,
  );
  stageProposal(mail, "local_file", op, [], false);
  const proposal = listProposals("local_file", "review").find(
    (row) => row.source_message_id === mail.id,
  )!;
  decideProposal(proposal.proposal_id, { decision: "approve" });
  await runProposal(proposal.proposal_id);
  assert.equal(getProposal(proposal.proposal_id)?.status, "executed");
  assert.equal(
    readFileSync(join(root, "notes.md"), "utf8"),
    "# Reviewed notes",
  );
});

test("GitHub and reply execution use the approved destination and draft-only transport", async () => {
  const mail = await incoming(
    "5",
    "remote",
    "Please follow up with me about the issue we discussed.",
  );
  const evidence = mail.body;
  const dates = {
    access_token: "fake",
    scope: "https://www.googleapis.com/auth/gmail.modify",
    refresh_token: "fake",
    expiry_date: Date.now() + 3600000,
  };
  db.prepare("INSERT OR REPLACE INTO accounts(email,tokens) VALUES(?,?)").run(
    account,
    seal(dates),
  );
  stageProposal(
    mail,
    "github",
    {
      action_type: "CREATE_ISSUE",
      repo: "example/allowed",
      title: "Fixture issue",
      summary: "Fixture only",
      evidence,
      citations: [],
    },
    [],
    false,
  );
  stageProposal(
    mail,
    "reply",
    {
      action_type: "DRAFT_REPLY",
      to: "sarah@example.com",
      subject: "Re: Project Zephyr",
      body_markdown: "Received, thanks.",
      purpose: "personal_follow_up",
      evidence,
      citations: [],
    },
    [],
    false,
  );
  const calls: string[] = [];
  globalThis.fetch = async (input, init) => {
    const dest = String(input);
    calls.push(String(init?.method || "GET") + " " + dest);
    if (dest === "https://api.github.com/repos/example/allowed/issues")
      return Response.json({ number: 5 });
    if (dest.endsWith("/messages/5?format=minimal"))
      return Response.json({ threadId: "thread" });
    if (dest.endsWith("/drafts")) {
      const message = JSON.parse(String(init?.body)).message;
      assert.equal(message.threadId, "thread");
      assert.match(
        Buffer.from(message.raw, "base64url").toString(),
        /To: sarah@example\.com/,
      );
      return Response.json({ id: "local-draft-receipt" });
    }
    throw new Error("Unexpected test transport");
  };
  try {
    const rows = listProposals(undefined, "review").filter(
      (row) => row.source_message_id === mail.id,
    );
    for (const row of rows) {
      await runProposal(row.proposal_id);
      decideProposal(row.proposal_id, { decision: "approve" });
      await runProposal(row.proposal_id);
      assert.equal(getProposal(row.proposal_id)?.status, "executed");
    }
    assert.equal(calls.length, 3);
    assert.ok(calls.every((call) => !call.includes("/send")));
  } finally {
    globalThis.fetch = original;
  }
});

test("the Git executor commits the approved index to an agent branch without changing the checked-out branch", async () => {
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  git("init", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.com");
  git("-c", "commit.gpgSign=false", "commit", "--allow-empty", "-m", "Base");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(join(repo, "fixture.txt"), "approved content");
  git("add", "fixture.txt");
  const mail = await incoming(
    "6",
    "staged",
    "Commit the staged notes on a feature branch.",
  );
  stageProposal(
    mail,
    "github",
    {
      action_type: "STAGE_COMMIT",
      repo: "example/allowed",
      branch: "agent/fixture",
      summary: "Add reviewed fixture",
      evidence: mail.body,
      citations: [],
    },
    [],
    false,
  );
  const proposal = listProposals("github", "review").find(
    (row) => row.source_message_id === mail.id,
  )!;
  decideProposal(proposal.proposal_id, { decision: "approve" });
  await runProposal(proposal.proposal_id);
  assert.equal(getProposal(proposal.proposal_id)?.status, "executed");
  assert.equal(git("branch", "--show-current"), "main");
  assert.equal(git("show", "agent/fixture:fixture.txt"), "approved content");
});
test("organization mail flags are private, grouped and idempotent, and cannot enter reply review", async (t) => {
  const { storeAccountActions, organizationMailSummary } =
    await import("../src/organization-mail.js");
  const { replyEligible } = await import("../src/mail-triage.js");
  async function notice(
    id: string,
    subject: string,
    body: string,
    html = false,
    receivedAt = now,
  ) {
    return persistMail(
      account,
      id,
      await simpleParser(
        [
          "From: Service Security <notifications@eu.example.org>",
          "Auto-Submitted: auto-generated",
          "Subject: " + subject,
          "Content-Type: " + (html ? "text/html" : "text/plain"),
          "",
          body,
        ].join("\r\n"),
      ),
      receivedAt,
    );
  }
  const otp = await notice(
    "org-code",
    "Your verification code",
    "Your verification code is 402193",
  );
  await notice(
    "org-code",
    "Your verification code",
    "Your verification code is 402193",
  );
  await notice(
    "org-link",
    "Confirmation link",
    '<a href="https://example.org/internal-secret">Confirm your account</a>',
    true,
  );
  await notice(
    "org-plain-link",
    "Verification link",
    "Verify your account at the link below:\nhttps://example.org/internal-secret",
  );
  assert.equal(organizationMailSummary().otp_count, 3);
  const verifyResponse = await original(url + "/api/verification");
  assert.equal(verifyResponse.headers.get("cache-control"), "no-store");
  const notices = await verifyResponse.json();
  assert.equal(notices.length, 3);
  assert.equal(
    notices.filter((notice: { code: string }) => notice.code === "402193")
      .length,
    1,
  );
  assert.equal(
    notices.filter(
      (notice: { link: string }) =>
        notice.link === "https://example.org/internal-secret",
    ).length,
    2,
  );
  const stored = db
    .prepare("SELECT payload FROM verification_details WHERE message_id=?")
    .get(otp.id);
  assert.doesNotMatch(String(stored?.payload), /402193/);
  const expired = await notice(
    "expired-code",
    "Your login code",
    "Your login code is 519874",
    false,
    new Date(now.getTime() - 86400000),
  );
  const { scheduleVerificationMail } =
    await import("../src/verification-mail.js");
  scheduleVerificationMail();
  scheduleVerificationMail();
  assert.equal(
    db
      .prepare("SELECT requested FROM jobs WHERE kind='sort-trash' AND email=?")
      .get(expired.id)?.requested,
    0,
  );
  assert.doesNotMatch(
    await (await original(url + "/api/verification")).text(),
    /519874/,
  );
  let trashed = false;
  const fetchMock = t.mock.method(
    globalThis,
    "fetch",
    async (input, options) => {
      const path = new URL(String(input)).pathname;
      if (options?.method === "POST") {
        assert.equal(path, "/gmail/v1/users/me/messages/expired-code/trash");
        trashed = true;
        return Response.json({});
      }
      return Response.json({ labelIds: [] }); // Gmail archived the old OTP.
    },
  );
  await trashSortedMessage(expired.id);
  fetchMock.mock.restore();
  assert.ok(trashed);
  assert.equal(otp.body, "");
  assert.doesNotMatch(
    JSON.stringify(organizationMailSummary()),
    /402193|internal-secret/,
  );
  assert.equal(
    db
      .prepare("SELECT current_turn_text FROM email_messages WHERE id=?")
      .get(otp.id)?.current_turn_text,
    "",
  );
  const body =
    "Please review the updated security policy for your account: @Example-Handle.";
  const first = await notice(
    "org-one",
    "Security policy action required",
    body,
  );
  const second = await notice(
    "org-two",
    "Account security policy",
    body.replace("Example-Handle", "example-handle"),
  );
  const unresolved = await notice(
    "org-three",
    "Account security policy",
    "Please review the new security policy on your account.",
  );
  for (const item of [first, first, second, unresolved]) {
    storeAccountActions(item, [
      {
        action_type: "FLAG_ACCOUNT_ACTION",
        account_identifier:
          item === unresolved ? "invented-handle" : "@Example-Handle",
        evidence: item.body,
        citations: [],
      },
    ]);
  }
  assert.equal(
    organizationMailSummary().account_actions[0].organization,
    "example.org",
  );
  assert.equal(organizationMailSummary().account_actions[0].count, 2);
  assert.equal(organizationMailSummary().unassigned[0].count, 1);
  assert.equal(replyEligible(first), false);
  assert.throws(
    () =>
      stageProposal(
        first,
        "reply",
        {
          action_type: "DRAFT_REPLY",
          to: first.sender,
          subject: "Re: Update",
          body_markdown: "Okay",
          purpose: "personal_follow_up",
          evidence: body,
          citations: [],
        },
        [],
        false,
      ),
    /named individual/,
  );
  const promotion = await incoming(
    "org-promo",
    "promo",
    "Please connect for our exclusive offer.",
  );
  assert.equal(replyEligible(promotion), false);
});
