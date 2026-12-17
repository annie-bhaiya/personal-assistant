import { indexDocuments } from "./documents.js";
import { simpleParser } from "mailparser";
import { accountProviders, config, extractorOrigin } from "./config.js";
import {
  account,
  db,
  enqueue,
  enqueueCalendarPublish,
  saveEvent,
  setting,
  setSetting,
  type Event,
} from "./store.js";
import { api, ApiError, ReconnectRequiredError } from "./providers.js";
import { hash, invitations } from "./extract.js";
import { meals } from "./meals.js";
import { DateTime } from "luxon";
import { persistMail, splitQuotes } from "./mail-context.js";
import {
  needsVerificationDetails,
  saveVerification,
  scheduleVerificationMail,
} from "./verification-mail.js";
import { indexEmbeddings, indexLexical } from "./rag.js";
import { processAgentMail } from "./pipeline.js";
import { runProposal } from "./executors.js";
import { sourceMail } from "./proposals.js";
import { sortIncoming, trashSortedMessage } from "./mail-sorter.js";
const gmail = "/gmail/v1/users/me";
async function ingest(
  email: string,
  id: string,
  raw: string,
  receivedDate?: Date,
  sortEligible = true,
  promotionsTab = false,
  read?: boolean,
) {
  const mail = await simpleParser(Buffer.from(raw, "utf8"), {
    maxHtmlLengthToParse: 0,
    skipHtmlToText: true,
    skipTextToHtml: true,
  });
  const context = persistMail(email, id, mail, receivedDate, read);
  if (context.verification) {
    db.prepare("INSERT OR IGNORE INTO messages VALUES(?,?)").run(email, id);
    return;
  }
  const calendars = mail.attachments.filter(
    (a) =>
      a.contentType === "text/calendar" ||
      a.filename?.toLowerCase().endsWith(".ics"),
  );
  const events = calendars.flatMap((a) =>
    invitations(a.content.toString(), email, id),
  );
  const calendarUpdate = events.some(
    (event) =>
      event.status === "cancelled" ||
      db.prepare("SELECT 1 FROM events WHERE id=?").get(event.id),
  );
  const broadcast =
    mail.headers.has("list-id") ||
    mail.headers.has("list-unsubscribe") ||
    /^(bulk|list)$/i.test(String(mail.headers.get("precedence") || "")) ||
    /\b(?:dear all|all are invited|register now|unsubscribe)\b/i.test(
      context.body,
    );
  if (
    sortEligible &&
    !calendarUpdate &&
    !mail.inReplyTo &&
    !mail.references &&
    context.sender !== email &&
    (await sortIncoming(context, broadcast, promotionsTab))
  ) {
    db.prepare("INSERT OR IGNORE INTO messages VALUES(?,?)").run(email, id);
    return;
  }
  for (const event of events) saveEvent(event);
  indexLexical(context);
  if (
    !calendars.length &&
    !context.verification &&
    context.sender !== email &&
    config.OLLAMA_SERVICE_KEY &&
    (context.body || context.subject || context.attachments.length)
  )
    enqueue("agent-mail", context.id);
  // Some senders use text/calendar as the whole MIME body (mailparser exposes it as an attachment).
  db.prepare("INSERT OR IGNORE INTO messages VALUES(?,?)").run(email, id);
}
async function gmailMessage(email: string, id: string) {
  if (
    db.prepare("SELECT 1 FROM messages WHERE account=? AND id=?").get(email, id)
  )
    return;
  try {
    const m = await api(
      email,
      `${gmail}/messages/${encodeURIComponent(id)}?format=raw`,
    );
    if (m.labelIds?.includes("DRAFT")) return;
    await ingest(
      email,
      id,
      Buffer.from(m.raw, "base64url").toString(),
      m.internalDate ? new Date(Number(m.internalDate)) : undefined,
      (m.labelIds?.includes("INBOX") &&
        !m.labelIds.some((label: string) =>
          ["STARRED", "SENT", "TRASH", "SPAM"].includes(label),
        )) ||
        false,
      m.labelIds?.includes("CATEGORY_PROMOTIONS"),
      m.labelIds ? !m.labelIds.includes("UNREAD") : undefined,
    );
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return;
    throw e;
  }
}
async function gmailBackfill(email: string) {
  let page = "";
  do {
    const q = new URLSearchParams({
      q: `newer_than:${config.INITIAL_SYNC_DAYS}d`,
      maxResults: "100",
      ...(page ? { pageToken: page } : {}),
    });
    const data = await api(email, `${gmail}/messages?${q}`);
    for (const m of data.messages ?? []) await gmailMessage(email, m.id);
    page = data.nextPageToken ?? "";
  } while (page);
}
export async function syncGmail(email: string) {
  let history = account(email)!.history;
  for (;;) {
    const fresh = !history;
    if (!history) {
      const profile = await api(email, `${gmail}/profile`);
      const cursor: unknown = profile.historyId;
      if (typeof cursor !== "string" || !cursor)
        throw new Error("Gmail profile did not return a history cursor");
      await gmailBackfill(email);
      history = cursor;
      db.prepare("UPDATE accounts SET history=? WHERE email=?").run(
        history,
        email,
      );
    }
    let page = "";
    let next = history;
    try {
      do {
        const data = await api(
          email,
          `${gmail}/history?${new URLSearchParams({ startHistoryId: history, ...(page ? { pageToken: page } : {}) })}`,
        );
        for (const h of data.history ?? []) {
          for (const [updates, read] of [
            [h.labelsAdded, false],
            [h.labelsRemoved, true],
          ] as const)
            for (const item of updates || [])
              if (item.labelIds?.includes("UNREAD"))
                db.prepare(
                  "UPDATE mail_metadata SET is_read=? WHERE message IN (SELECT id FROM email_messages WHERE account_email=? AND provider_id=?)",
                ).run(Number(read), email, item.message.id);
          for (const m of h.messagesAdded ?? [])
            await gmailMessage(email, m.message.id);
        }
        next = data.historyId ?? next;
        page = data.nextPageToken ?? "";
      } while (page);
      db.prepare("UPDATE accounts SET history=? WHERE email=?").run(
        next,
        email,
      );
      break;
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) throw error;
      db.prepare("UPDATE accounts SET history=NULL WHERE email=?").run(email);
      if (fresh) throw error;
      history = null;
    }
  }
  enqueueCalendarPublish();
}
export async function syncMicrosoft(email: string) {
  const folders: string[] = [];
  async function discover(path: string) {
    let url = path;
    do {
      const page = await api(email, url);
      for (const folder of page.value ?? []) {
        folders.push(folder.id);
        if (folder.childFolderCount)
          await discover(
            `/v1.0/me/mailFolders/${encodeURIComponent(folder.id)}/childFolders?$select=id,childFolderCount&$top=100`,
          );
      }
      url = page["@odata.nextLink"] ?? "";
    } while (url);
  }
  await discover("/v1.0/me/mailFolders?$select=id,childFolderCount&$top=100");
  for (const folder of folders) await syncMicrosoftFolder(email, folder);
  enqueueCalendarPublish();
}
async function syncMicrosoftFolder(email: string, folder: string) {
  const key = `delta:${email}:${folder}`;
  const initial = !setting(key);
  let url =
    setting(key) ??
    `/v1.0/me/mailFolders/${encodeURIComponent(folder)}/messages/delta?$select=id,receivedDateTime,isDraft,isRead&$top=50`;
  const cutoff = Date.now() - config.INITIAL_SYNC_DAYS * 86400000;
  for (;;) {
    let data: any;
    try {
      data = await api(email, url);
    } catch (e) {
      if (e instanceof ApiError && e.status === 410 && setting(key)) {
        db.prepare("DELETE FROM settings WHERE key=?").run(key);
        await syncMicrosoftFolder(email, folder);
        return;
      }
      if (e instanceof ApiError && e.status === 404) return;
      throw e;
    }
    for (const m of data.value ?? []) {
      if (
        m["@removed"] ||
        m.isDraft ||
        (initial && Date.parse(m.receivedDateTime) < cutoff)
      )
        continue;
      if (typeof m.isRead === "boolean")
        db.prepare(
          "UPDATE mail_metadata SET is_read=? WHERE message IN(SELECT id FROM email_messages WHERE account_email=? AND provider_id=?)",
        ).run(Number(m.isRead), email, m.id);
      if (
        db
          .prepare("SELECT 1 FROM messages WHERE account=? AND id=?")
          .get(email, m.id)
      )
        continue;
      try {
        const raw = await api(
          email,
          `/v1.0/me/messages/${encodeURIComponent(m.id)}/$value`,
          {},
          true,
        );
        await ingest(
          email,
          m.id,
          raw,
          m.receivedDateTime ? new Date(m.receivedDateTime) : undefined,
          true,
          false,
          m.isRead,
        );
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) continue;
        throw e;
      }
    }
    if (data["@odata.nextLink"]) {
      url = data["@odata.nextLink"];
      continue;
    }
    if (data["@odata.deltaLink"]) setSetting(key, data["@odata.deltaLink"]);
    break;
  }
}
export async function syncCalendar(email: string) {
  let page = "";
  const staged: any[] = [];
  const bounds = {
    timeMin: new Date(Date.now() - 30 * 86400000).toISOString(),
    timeMax: new Date(Date.now() + 90 * 86400000).toISOString(),
  };
  do {
    const data = await api(
      email,
      `/calendar/v3/calendars/primary/events?${new URLSearchParams({ singleEvents: "true", maxResults: "2500", ...bounds, ...(page ? { pageToken: page } : {}) })}`,
    );
    staged.push(...(data.items ?? []));
    page = data.nextPageToken ?? "";
  } while (page);
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM events WHERE account=? AND source='google'").run(
      email,
    );
    for (const e of staged) {
      const id = hash(`${email}:google:${e.id}`);
      if (e.status === "cancelled") {
        db.prepare(
          "UPDATE events SET status='cancelled',updated=? WHERE id=?",
        ).run(Date.now(), id);
        continue;
      }
      const start = e.start?.dateTime ?? e.start?.date;
      const end = e.end?.dateTime ?? e.end?.date;
      if (!start || !end) continue;
      saveEvent({
        id,
        account: email,
        source: "google",
        source_id: e.id,
        title: e.summary ?? "Untitled event",
        start: normalize(start),
        end: normalize(end),
        status: "confirmed",
        description: (e.description ?? "").slice(0, 10000),
        metadata: JSON.stringify({
          allDay: Boolean(e.start.date && e.end.date),
          location: e.location,
          transparent: e.transparency === "transparent",
        }),
      });
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
function normalize(value: string) {
  return new Date(
    value.length === 10 ? `${value}T00:00:00+05:30` : value,
  ).toISOString();
}
export async function publish() {
  const email = config.GOOGLE_TARGET_ACCOUNT;
  if (!email) return;
  if (!account(email))
    throw new Error("Connect GOOGLE_TARGET_ACCOUNT to enable publishing");
  let calendar = setting("assistant_calendar");
  if (!calendar) {
    const existing = await api(email, "/calendar/v3/users/me/calendarList");
    calendar = existing.items?.find(
      (c: any) => c.description === "Managed by personal-assistant-backend",
    )?.id;
    if (!calendar) {
      const c = await api(email, "/calendar/v3/calendars", {
        method: "POST",
        body: JSON.stringify({
          summary: "Personal Assistant",
          description: "Managed by personal-assistant-backend",
          timeZone: "Asia/Kolkata",
        }),
      });
      calendar = c.id;
    }
    setSetting("assistant_calendar", calendar!);
  }
  const now = new Date();
  const horizon = new Date(+now + 30 * 86400000);
  const mealEvents: Event[] = meals(
    now.toISOString(),
    horizon.toISOString(),
  ).map((m) => ({
    id: hash(m.id),
    account: null,
    source: "mess",
    source_id: m.id,
    title: m.title,
    start: m.start!,
    end: m.end!,
    status: m.status,
    description: [...m.items, ...m.common].join("\n"),
  }));
  const events = [
    ...(db
      .prepare(
        "SELECT * FROM events WHERE source IN ('invitation','email') AND status IN ('confirmed','cancelled','dismissed')",
      )
      .all() as unknown as Event[]),
    ...mealEvents,
  ];
  for (const event of events) {
    const old = db
      .prepare("SELECT * FROM exports WHERE event_id=?")
      .get(event.id) as any;
    const remote = hash(`assistant:${event.id}`);
    const fp = hash(JSON.stringify(event));
    const path = `/calendar/v3/calendars/${encodeURIComponent(calendar!)}/events`;
    if (event.status === "cancelled" || event.status === "dismissed") {
      if (old) {
        try {
          await api(email, `${path}/${old.remote_id}?sendUpdates=none`, {
            method: "DELETE",
          });
        } catch (e) {
          if (!(e instanceof ApiError && [404, 410].includes(e.status)))
            throw e;
        }
        db.prepare("DELETE FROM exports WHERE event_id=?").run(event.id);
      }
      continue;
    }
    if (old?.fingerprint === fp) continue;
    const allDay = JSON.parse(event.metadata ?? "{}").allDay;
    const body = {
      id: remote,
      summary: event.title,
      description: event.description,
      start: allDay
        ? {
            date: DateTime.fromISO(event.start)
              .setZone("Asia/Kolkata")
              .toISODate(),
          }
        : { dateTime: event.start, timeZone: "Asia/Kolkata" },
      end: allDay
        ? {
            date: DateTime.fromISO(event.end)
              .setZone("Asia/Kolkata")
              .toISODate(),
          }
        : { dateTime: event.end, timeZone: "Asia/Kolkata" },
      extendedProperties: { private: { assistantEventId: event.id } },
      transparency: event.source === "mess" ? "transparent" : "opaque",
    };
    try {
      await api(
        email,
        old ? `${path}/${remote}?sendUpdates=none` : `${path}?sendUpdates=none`,
        { method: old ? "PUT" : "POST", body: JSON.stringify(body) },
      );
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && !old)
        await api(email, `${path}/${remote}?sendUpdates=none`, {
          method: "PUT",
          body: JSON.stringify(body),
        });
      else if (e instanceof ApiError && e.status === 404 && old)
        await api(email, `${path}?sendUpdates=none`, {
          method: "POST",
          body: JSON.stringify(body),
        });
      else throw e;
    }
    db.prepare(
      "INSERT INTO exports VALUES(?,?,?) ON CONFLICT(event_id) DO UPDATE SET fingerprint=excluded.fingerprint",
    ).run(event.id, remote, fp);
  }
}
async function rescanText() {
  const ready = await fetch(new URL("/ready", extractorOrigin), {
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!ready.ok) throw new Error("Text rescan is waiting for the Ollama model");
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM messages").run();
    db.prepare("UPDATE accounts SET history=NULL").run();
    db.prepare("DELETE FROM settings WHERE key LIKE 'delta:%'").run();
    db.prepare(
      `DELETE FROM events WHERE source='email' AND status='review' AND id NOT IN
        (SELECT legacy_event_id FROM action_proposals WHERE legacy_event_id IS NOT NULL)`,
    ).run();
    // A new generation can analyze old messages without invalidating review rows.
    setSetting("mail:rescan", String(Date.now()));
    schedule();
    db.prepare(
      "UPDATE jobs SET available=? WHERE kind IN ('gmail','microsoft')",
    ).run(Date.now());
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

const busy = {
  mail: false,
  calendar: false,
  action: false,
  inference: false,
  index: false,
};

async function readVerification(id: string) {
  if (!needsVerificationDetails(id)) return;
  const mail = sourceMail(id);
  if (!accountProviders.has(mail.account) || !account(mail.account)) return;
  const message = encodeURIComponent(mail.providerId);
  try {
    const raw =
      accountProviders.get(mail.account) === "google"
        ? Buffer.from(
            (await api(mail.account, `${gmail}/messages/${message}?format=raw`))
              .raw,
            "base64url",
          )
        : await api(
            mail.account,
            `/v1.0/me/messages/${message}/$value`,
            {},
            true,
          );
    const parsed = await simpleParser(raw, {
      skipHtmlToText: true,
      skipTextToHtml: true,
    });
    saveVerification(
      id,
      mail.receivedAt,
      parsed.subject || "",
      splitQuotes(parsed.text || "").current,
      parsed.html || "",
    );
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 404) throw error;
    saveVerification(id, mail.receivedAt, "", "", "");
  }
}
export async function work(lane: keyof typeof busy = "mail") {
  if (busy[lane]) return;
  busy[lane] = true;
  try {
    const job = db
      .prepare(
        `SELECT * FROM jobs WHERE available<=? AND locked=0
          AND NOT EXISTS (
            SELECT 1 FROM accounts
            WHERE accounts.email=jobs.email AND reconnect_required=1
              AND jobs.kind IN ('gmail','microsoft','calendar','publish')
          )
          AND NOT EXISTS (
            SELECT 1 FROM email_messages e JOIN accounts a ON a.email=e.account_email
            WHERE jobs.kind IN ('verification-read','sort-trash') AND e.id=jobs.email AND a.reconnect_required=1
          )
          AND NOT EXISTS (
            SELECT 1 FROM action_proposals p JOIN accounts a ON a.email=p.account_email
            WHERE jobs.kind='proposal' AND p.proposal_id=jobs.email AND p.action_type='DRAFT_REPLY' AND a.reconnect_required=1
          )
          AND (CASE WHEN kind IN ('calendar','publish') THEN 'calendar'
                    WHEN kind='agent-mail' THEN 'inference'
                    WHEN kind IN ('documents','rag-feedback') THEN 'index' WHEN kind IN ('proposal','sort-trash') THEN 'action' ELSE 'mail' END)=?
          ORDER BY kind='rescan-text' DESC, available, id LIMIT 1`,
      )
      .get(Date.now(), lane) as any;
    if (!job) return;
    db.prepare("UPDATE jobs SET locked=1 WHERE id=?").run(job.id);
    try {
      switch (job.kind) {
        case "verification-read":
          await readVerification(job.email);
          break;
        case "agent-mail": {
          const mail = sourceMail(job.email);
          const discarded = db
            .prepare(
              "SELECT 1 FROM mail_sort WHERE message_id=? AND status IN ('trashed','pending','gone')",
            )
            .get(mail.id);
          if (!discarded && accountProviders.has(mail.account))
            await processAgentMail(mail);
          break;
        }
        case "sort-trash":
          await trashSortedMessage(job.email);
          break;
        case "gmail":
          if (accountProviders.get(job.email) === "google")
            await syncGmail(job.email);
          break;
        case "microsoft":
          if (accountProviders.get(job.email) === "microsoft")
            await syncMicrosoft(job.email);
          break;
        case "rescan-text":
          await rescanText();
          break;
        case "calendar":
          if (accountProviders.get(job.email) === "google")
            await syncCalendar(job.email);
          break;
        case "renew":
          // Discard legacy webhook renewal jobs after switching to local polling.
          break;
        case "publish":
          if (job.email === config.GOOGLE_TARGET_ACCOUNT) await publish();
          break;
        case "proposal":
          await runProposal(job.email);
          break;
        case "documents":
          if (await indexDocuments()) enqueue("documents", "");
          break;
        case "rag-feedback":
          for (const m of db
            .prepare(
              "SELECT id FROM email_messages WHERE account_email=? AND subject<>'Verification notice' AND NOT EXISTS(SELECT 1 FROM mail_revisions WHERE message=email_messages.id) AND NOT EXISTS (SELECT 1 FROM mail_sort s WHERE s.message_id=email_messages.id AND s.status IN ('pending','trashed','gone')) LIMIT 10",
            )
            .all(job.email))
            indexLexical(sourceMail(String(m.id)));
          await indexEmbeddings(job.email, "");
          break;
        default:
          throw new Error("Unknown job type");
      }
      const result = db
        .prepare("DELETE FROM jobs WHERE id=? AND requested=?")
        .run(job.id, job.requested);
      if (!result.changes)
        db.prepare(
          "UPDATE jobs SET locked=0,available=?,attempts=0,last_error=NULL WHERE id=?",
        ).run(Date.now(), job.id);
    } catch (e) {
      if (e instanceof ReconnectRequiredError) {
        db.prepare("UPDATE jobs SET locked=0 WHERE id=?").run(job.id);
        return;
      }
      const message = e instanceof Error ? e.message : "Job failed";
      const cause =
        e instanceof Error
          ? (e.cause as NodeJS.ErrnoException | undefined)
          : undefined;
      const code = cause?.code;
      const detail =
        code && /^[A-Z][A-Z0-9_]+$/.test(code)
          ? `${message} (${code})`
          : message;
      console.error("Job failed", {
        kind: job.kind,
        id: job.id,
        error: e instanceof Error ? e.name : "unknown",
      });
      db.prepare(
        "UPDATE jobs SET locked=0,attempts=attempts+1,last_error=?,available=? WHERE id=?",
      ).run(
        detail,
        Date.now() +
          Math.min(
            3600000,
            (1000 + Math.random() * 250) * 2 ** Math.min(job.attempts + 1, 12),
          ),
        job.id,
      );
    }
  } finally {
    busy[lane] = false;
  }
}
export function schedule({ immediately = false } = {}) {
  scheduleVerificationMail();
  if (
    process.env.CHAT_DOCUMENT_ROOTS ||
    db.prepare("SELECT 1 FROM documents").get()
  )
    enqueue("documents", "");
  for (const [email, service] of accountProviders) {
    const stored = account(email);
    if (!stored || stored.reconnect_required) continue;
    enqueue(service === "google" ? "gmail" : "microsoft", email);
    if (service === "google") enqueue("calendar", email);
  }
  const target = account(config.GOOGLE_TARGET_ACCOUNT);
  if (target && !target.reconnect_required) enqueueCalendarPublish();
  if (immediately) {
    db.prepare(
      `UPDATE jobs SET available=MIN(available, ?)
      WHERE locked=0 AND kind IN ('gmail','microsoft','calendar','publish')`,
    ).run(Date.now());
  }
}
