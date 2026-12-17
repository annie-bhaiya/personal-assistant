import { matchEvents } from "./chat-lookup.js";
import { randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import { db, account, setting } from "./store.js";
import { config, accountProviders, extractorOrigin } from "./config.js";
import {
  googleGmailPermissionsGranted,
  microsoftMailWriteGranted,
} from "./providers.js";
import {
  generationModelSetting,
  extractorModelHeaders,
} from "./agent-client.js";
import { meals, zone } from "./meals.js";
import { registry, type Action } from "./chat-registry.js";
import { digest } from "./harness.js";
import { fileRoots, githubRepos, gitPaths, ProposalError } from "./policy.js";
import { verificationInbox } from "./verification-mail.js";
import { getProposal, sourceMail, type Proposal } from "./proposals.js";
import { z } from "zod";

export type Args = Record<string, any>;
export function requireRecord<T>(
  value: T | undefined | null,
  message = "Record unavailable. Refresh your selection.",
): T {
  if (value == null) throw new ProposalError(message);
  return value;
}
export function scoped(mailbox: string) {
  if (!accountProviders.has(mailbox))
    throw new ProposalError("Choose a configured mailbox");
  return mailbox;
}
export function message(a: Args) {
  const m = sourceMail(a.messageId);
  if (m.verification || m.account !== scoped(a.account))
    throw new ProposalError("Message unavailable in this mailbox");
  return m;
}
const match = (value: string, query?: string) =>
  !query || value.toLowerCase().includes(query.toLowerCase());
const coverage = (scope: string[], ...limitations: string[]) => ({
  scope,
  asOf: new Date().toISOString(),
  complete: !limitations.length,
  limitations,
});
export function snapshot(scope: string, items: unknown) {
  const key = randomUUID();
  db.prepare("DELETE FROM snapshots WHERE created<?").run(
    Date.now() - 86400000,
  );
  db.prepare("INSERT INTO snapshots VALUES(?,?,?,?)").run(
    key,
    scope,
    JSON.stringify(items),
    Date.now(),
  );
  return key;
}
export function snapshotItems(id: string, scope: string) {
  const row = requireRecord(
    db
      .prepare(
        "SELECT items FROM snapshots WHERE id=? AND scope=? AND created>?",
      )
      .get(id, scope, Date.now() - 86400000),
    "Refresh the displayed list",
  );
  return JSON.parse(String(row.items));
}
const visibleMail =
  "FROM email_messages e LEFT JOIN mail_metadata m ON e.id=m.message WHERE e.subject<>'Verification notice' AND e.account_email=?";
function mailLookup(action: Action, a: Args) {
  const f = a.filters || {};
  const limitations = [
    "Indexed mail only. Provider changes and truncated bodies may be missing.",
  ];
  const dir = a.order === "oldest" || action === "mail.thread" ? "ASC" : "DESC";
  const fields =
    "SELECT e.id messageId,e.thread_id threadId,e.subject,e.sender,e.received_at receivedAt,substr(e.current_turn_text,1,600) excerpt ";
  const conditions: string[] = [],
    params: (string | number)[] = [a.account];
  const where = (sql: string, param: string | number) => {
    conditions.push(sql);
    params.push(param);
  };
  if (a.threadId) where("e.thread_id=?", a.threadId);
  if (f.from)
    where(
      "e.sender IN (SELECT lower(value) FROM json_each(?))",
      JSON.stringify(f.from),
    );
  for (const [key, col] of [
    ["to", "recipients"],
    ["cc", "cc"],
  ])
    if (f[key])
      where(
        "EXISTS(SELECT 1 FROM json_each(m." +
          col +
          ") WHERE value IN (SELECT lower(value) FROM json_each(?)))",
        JSON.stringify(f[key]),
      );
  if (f.range) {
    where("received_at>=?", new Date(f.range.from).toISOString());
    where("received_at<?", new Date(f.range.to).toISOString());
  }
  if (f.subjectContains)
    where("instr(lower(subject),lower(?))>0", f.subjectContains);
  if (f.bodyPhrase)
    where("instr(lower(current_turn_text),lower(?))>0", f.bodyPhrase);
  for (const phrase of f.excludePhrases || [])
    where(
      "instr(lower(subject||char(10)||current_turn_text),lower(?))=0",
      phrase,
    );
  if (f.read != null) where("m.is_read=?", Number(f.read));
  if (f.hasAttachment != null)
    where("(json_array_length(attachments_json)>0)=?", Number(f.hasAttachment));
  if (f.filenameSuffix) {
    where(
      "EXISTS(SELECT 1 FROM json_each(attachments_json) WHERE lower(substr(json_extract(value,'$.name'),-length(?)))=lower(?))",
      f.filenameSuffix,
    );
    params.push(f.filenameSuffix);
  }
  const from = visibleMail + conditions.map((s) => " AND " + s).join("");
  const info = coverage([a.account], ...limitations);
  if (action === "mail.count")
    return {
      unit: a.unit,
      count: db
        .prepare(
          "SELECT count(" +
            (a.unit === "threads" ? "DISTINCT e.thread_id" : "*") +
            ") n " +
            from,
        )
        .get(...params)!.n,
      coverage: info,
    };
  const order = " ORDER BY receivedAt " + dir + ",messageId";
  if (action === "mail.thread")
    return {
      messages: db.prepare(fields + from + order).all(...params),
      coverage: info,
    };
  const scope = digest([a.account, f, dir]);
  const limit = a.limit || 10;
  const ids: string[] = a.cursor
    ? snapshotItems(a.cursor, scope)
    : db
        .prepare(
          "SELECT e.id messageId,e.received_at receivedAt " + from + order,
        )
        .all(...params)
        .map((r) => String(r.messageId));
  const items = db
    .prepare(
      fields + from + " AND e.id IN(SELECT value FROM json_each(?))" + order,
    )
    .all(...params, JSON.stringify(ids.slice(0, limit)));
  return {
    items,
    nextCursor: ids.length > limit ? snapshot(scope, ids.slice(limit)) : null,
    truncated: ids.length > limit,
    coverage: info,
  };
}
export function eventCard(e: Args) {
  const meta = JSON.parse(e.metadata || "{}");
  return {
    id: e.id,
    title: e.title,
    start: e.start,
    end: e.end,
    allDay: !!meta.allDay,
    source: e.source === "mess" ? "meal" : e.source,
    status: e.status,
    account: e.account,
    description: e.description,
    location: meta.location,
    transparent: e.source === "mess" || !!meta.transparent,
    recurring: !!meta.recurring,
  };
}
const permitted = (e: Args) => !e.account || accountProviders.has(e.account);
export function eventRow(id: string) {
  const row = db.prepare("SELECT * FROM events WHERE id=?").get(id);
  return requireRecord(row && permitted(row) ? row : null);
}
function calendar(action: Action, a: Args) {
  if (action === "calendar.detail") {
    if (/^meal:\d{4}-\d\d-\d\d:[012]$/.test(a.eventId)) {
      const day = DateTime.fromISO(a.eventId.split(":")[1], { zone });
      return eventCard(
        requireRecord(
          meals(day.toISO()!, day.plus({ days: 1 }).toISO()!).find(
            (e) => e.id === a.eventId,
          ),
        ),
      );
    }
    return eventCard(eventRow(a.eventId));
  }
  if (action === "calendar.pending")
    return db
      .prepare("SELECT * FROM events WHERE status='review' ORDER BY start,id")
      .all()
      .filter(permitted)
      .filter((e) => !a.account || a.account === e.account)
      .map(eventCard);
  const { from, to } = a.range;
  const scope: string[] =
    a.accounts || (a.account ? [a.account] : [...accountProviders.keys()]);
  const info = coverage(
    scope,
    "Local calendar snapshot only. External changes may be missing.",
  );
  const rows = db
    .prepare(
      "SELECT * FROM events WHERE start<? AND end>? AND status NOT IN ('cancelled','dismissed') ORDER BY start,id",
    )
    .all(new Date(to).toISOString(), new Date(from).toISOString())
    .filter((e) => !e.account || scope.includes(String(e.account)))
    .map(eventCard);
  const allowed = (day: DateTime) =>
    !a.weekdays || a.weekdays.includes(day.setLocale("en").weekdayShort);
  if (action === "calendar.freeSlots") {
    const busy = rows.filter((e) => e.status === "confirmed" && !e.transparent);
    const slots = [];
    const limit = a.limit || 10;
    const finish = Date.parse(to),
      step = a.minutes * 60000;
    for (
      let day = DateTime.fromISO(from).setZone(zone).startOf("day");
      +day < finish;
      day = day.plus({ days: 1 })
    ) {
      if (!allowed(day)) continue;
      const at = (clock: string) =>
        Date.parse(day.toISODate() + "T" + clock + ":00+05:30");
      let t = Math.max(Date.parse(from), at(a.window.from));
      const max = Math.min(finish, at(a.window.to));
      while (t + step <= max) {
        const conflict = busy.find(
          (e) => Date.parse(e.start) < t + step && Date.parse(e.end) > t,
        );
        if (conflict) {
          t = Date.parse(conflict.end);
          continue;
        }
        if (slots.length === limit)
          return { slots, timezone: zone, coverage: info, truncated: true };
        slots.push({
          start: new Date(t).toISOString(),
          end: new Date(t + step).toISOString(),
        });
        t += step;
      }
    }
    return { slots, timezone: zone, coverage: info, truncated: false };
  }
  const events = [...rows, ...meals(from, to).map(eventCard)]
    .filter(
      (e) =>
        (!a.source || e.source === a.source) &&
        match(e.title, a.titleContains) &&
        match(e.location || "", a.locationContains) &&
        allowed(DateTime.fromISO(e.start).setZone(zone)),
    )
    .sort(
      (x, y) =>
        Date.parse(x.start) - Date.parse(y.start) || x.id.localeCompare(y.id),
    );
  const selected =
    action === "calendar.find" && a.query
      ? matchEvents(events, a.query)
      : events;
  return {
    timezone: zone,
    range: a.range,
    events: a.order === "latest" ? selected.reverse() : selected,
    coverage: info,
  };
}
export function card(r: Proposal) {
  const checks = JSON.parse(r.policy_checks_json);
  return {
    id: r.proposal_id,
    version: digest(r),
    domain: r.domain,
    operation: r.action_type,
    origin: r.owner_turn
      ? { kind: "owner", account: r.account_email, turnId: r.owner_turn }
      : {
          kind: "mail",
          account: r.account_email,
          messageId: r.source_message_id,
        },
    payload: JSON.parse(r.payload_json),
    evidence: r.evidence_quote,
    citations: JSON.parse(r.rag_citations_json),
    risk: r.risk_tier,
    conflicts: checks.conflicts,
    status: r.status,
    executionRef: r.execution_ref,
    error: r.execution_error,
    target: checks.target_title,
    git: checks.git && { tree: checks.git.tree, paths: checks.git.paths },
  };
}
export function proposal(id: string) {
  const p = requireRecord(getProposal(id));
  scoped(p.account_email);
  return p;
}
export function connections() {
  return Array.from(accountProviders, ([email, provider]) => {
    const row = account(email);
    return {
      account: email,
      provider,
      connected: !!row && !row.reconnect_required,
      reconnectRequired: !!row?.reconnect_required,
      permissionsUpdateRequired:
        !!row &&
        !(provider === "google"
          ? googleGmailPermissionsGranted(row)
          : microsoftMailWriteGranted(row)),
    };
  });
}
export async function models() {
  const preferred = setting(generationModelSetting) || null;
  if (config.OLLAMA_SERVICE_KEY)
    try {
      const r = await fetch(new URL("/ready", extractorOrigin), {
        headers: extractorModelHeaders(),
        redirect: "error",
        signal: AbortSignal.timeout(6000),
      });
      const v = z
        .object({
          status: z.string(),
          models: z.array(z.string()),
          model: z.string().optional(),
        })
        .parse(await r.json());
      return {
        preferred,
        readiness: v.status,
        available: v.models,
        active: v.model || null,
      };
    } catch {}
  return {
    preferred,
    readiness: config.OLLAMA_SERVICE_KEY ? "unavailable" : "disabled",
    available: [],
    active: null,
  };
}
export function notices() {
  return verificationInbox()
    .filter(
      (n) => accountProviders.has(String(n.account)) && (n.code || n.link),
    )
    .map((n) => ({
      noticeId: n.noticeId,
      account: n.account,
      organization: n.organization,
      receivedAt: n.received_at,
      hasCode: !!n.code,
      hasLink: !!n.link,
      hostname: n.link ? new URL(n.link).hostname : null,
    }));
}
export function sorter(account?: string) {
  return db
    .prepare(
      "SELECT e.id,e.account_email account,e.sender,e.subject,substr(e.current_turn_text,1,450) excerpt,s.status FROM email_messages e JOIN mail_sort s ON e.id=s.message_id WHERE s.status IN ('review','needs_access') AND subject<>'Verification notice' ORDER BY received_at DESC",
    )
    .all()
    .filter(permitted)
    .filter((e) => !account || account === e.account);
}
export async function read(action: Action, a: Args): Promise<any> {
  if (action.startsWith("calendar.")) return calendar(action, a);
  switch (action) {
    case "chat.help":
      return registry.filter(
        (t) => !a.tool || a.tool === t.tool || a.tool === t.action,
      );
    case "chat.navigate":
      return { tab: a.tab, hash: "#" + a.tab };
    case "menu.show": {
      const day = a.date
        ? DateTime.fromISO(a.date, { zone })
        : DateTime.now().setZone(zone).startOf("week");
      return {
        timezone: zone,
        meals: meals(
          day.startOf("day").toISO()!,
          day
            .startOf("day")
            .plus({ days: a.date ? 1 : 7 })
            .toISO()!,
        )
          .map((m) => ({
            weekday: DateTime.fromISO(m.start!).setZone(zone).weekdayLong,
            meal: m.title.slice(5).toLowerCase(),
            startLocal: m.start!.slice(11, 16),
            endLocal: m.end!.slice(11, 16),
            items: [...m.items, ...m.common],
          }))
          .filter((m) => !a.meal || a.meal === m.meal),
      };
    }
    case "todo.list":
      return db
        .prepare(
          "SELECT todo_id id,account_email account,title,status,due_at,priority,project_tag FROM todos ORDER BY due_at,id",
        )
        .all()
        .filter(permitted)
        .filter(
          (t) =>
            ["account", "status", "priority", "project_tag"].every(
              (k) => !a[k] || a[k] === t[k],
            ) &&
            match(String(t.title), a.query) &&
            (!a.dueBefore ||
              Date.parse(String(t.due_at)) < Date.parse(a.dueBefore)) &&
            (!a.dueOnOrAfter ||
              Date.parse(String(t.due_at)) >= Date.parse(a.dueOnOrAfter)),
        );
    case "mail.find":
    case "mail.count":
    case "mail.thread":
      return mailLookup(action, a);
    case "mail.addresses":
      return db
        .prepare(
          `WITH scoped AS (SELECT e.*,m.recipients,m.cc FROM email_messages e LEFT JOIN mail_metadata m ON m.message=e.id WHERE e.account_email=? AND e.subject<>'Verification notice'),
 addresses AS (SELECT sender address,coalesce(sender_name,'') name,received_at FROM scoped LEFT JOIN mail_sender_identity ON message_id=id
 UNION ALL SELECT value,'',received_at FROM scoped,json_each(recipients)
 UNION ALL SELECT value,'',received_at FROM scoped,json_each(cc))
 SELECT address,max(name) displayName,max(received_at) lastSeenAt FROM addresses WHERE address<>'' GROUP BY address ORDER BY lastSeenAt DESC`,
        )
        .all(a.account)
        .filter((t) => match(t.displayName + " " + String(t.address), a.name));
    case "mail.source": {
      const m = message(a);
      return {
        messageId: m.id,
        sender: m.sender,
        subject: m.subject,
        excerpt: m.body.slice(0, 2000),
        attachments: m.attachments.map((x) => ({
          id: x.id,
          name: x.name,
          available: !!x.data,
        })),
      };
    }
    case "sorter.list": {
      const items = sorter(a.account);
      return {
        snapshotId: snapshot(
          "sorter",
          items.map((t) => ({ id: t.id, account: t.account })),
        ),
        items,
      };
    }
    case "verification.today":
      return notices().filter(
        (n) =>
          (!a.account || a.account === n.account) &&
          match(String(n.organization), a.organization),
      );
    case "verification.show":
      return requireRecord(
        notices().find((n) => n.noticeId === a.noticeId),
        "Notice expired",
      );
    case "accountAction.list":
      return db
        .prepare(
          "SELECT organization,nullif(min(account_identifier),'') identifier,count(*) count,max(received_at) lastReceivedAt FROM organization_mail_flags JOIN email_messages ON id=message_id WHERE category='account_action' AND account_email IN(SELECT value FROM json_each(?)) GROUP BY organization,account_key",
        )
        .all(JSON.stringify([...accountProviders.keys()]))
        .filter(
          (t) =>
            match(String(t.organization), a.organization) &&
            (!a.group ||
              a.group === (t.identifier ? "assigned" : "unassigned")),
        );
    case "files.roots":
      return Object.keys(fileRoots).map((root) => ({ root }));
    case "github.repos":
      return [...githubRepos].map((repo) => ({
        repo,
        issuesEnabled: !!config.AGENT_GITHUB_TOKEN,
        localCommitEnabled: Object.hasOwn(gitPaths, repo),
      }));
    case "review.list":
      return (
        db
          .prepare("SELECT * FROM action_proposals ORDER BY created_at DESC")
          .all() as unknown as Proposal[]
      )
        .filter(
          (p) =>
            accountProviders.has(p.account_email) &&
            (!a.account || a.account === p.account_email) &&
            (!a.domain || a.domain === p.domain) &&
            (!a.status || a.status === p.status),
        )
        .map(card);
    case "review.detail":
      return card(proposal(a.id));
    case "connections.list":
      return connections().filter((c) => !a.account || a.account === c.account);
    case "ollama.models":
      return models();
    case "sync.status": {
      const m = await models();
      return {
        backend: "ok",
        polling: true,
        intervalSeconds: config.POLL_INTERVAL_SECONDS,
        extractor: m.readiness,
        activeModel: m.active,
      };
    }
    case "sync.jobs":
      return db
        .prepare(
          "SELECT j.kind,j.email target,j.attempts,j.available,j.last_error lastError,a.reconnect_required FROM jobs j LEFT JOIN accounts a ON j.email=a.email ORDER BY available",
        )
        .all()
        .filter(
          (j) =>
            (!a.kind || j.kind === a.kind) &&
            (!a.account || j.target === a.account),
        )
        .map(({ available, reconnect_required, ...j }) => ({
          ...j,
          availableAt: new Date(Number(available)).toISOString(),
          reconnectRequired: !!reconnect_required,
        }));
    default:
      throw new ProposalError("Unsupported read");
  }
}
