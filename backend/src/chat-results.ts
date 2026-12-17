import { z } from "zod";
import type { Action } from "./chat-registry.js";

// Minimum required result fields for each action. Keep display metadata while
// rejecting incomplete responses before subsequent steps can refer to them.
const text = z.string(),
  bool = z.boolean(),
  count = z.int().nonnegative(),
  id = text.min(1);
const obj = z.looseObject;
const event = obj({
  id,
  title: text,
  start: text,
  end: text,
  source: text,
  status: text,
  allDay: bool,
});
const proposal = obj({
  id,
  version: id,
  domain: id,
  operation: id,
  status: id,
  origin: obj({ account: id }),
  payload: obj({}),
  citations: z.array(text),
  evidence: text,
});
const draft = obj({
  account: id,
  draftId: id,
  version: id,
  bodyText: text,
  subject: text,
  to: z.array(z.email()),
  cc: z.array(z.email()),
  bcc: z.array(z.email()),
  attachments: z.array(obj({ name: text })),
});
const review = obj({ eventId: id, status: text });
const sorter = obj({ messageId: id, status: text });
const notice = obj({
  noticeId: id,
  organization: text,
  receivedAt: text,
  hasCode: bool,
  hasLink: bool,
});
const message = obj({ messageId: id, sender: text, excerpt: text });
const coverage = obj({
  scope: z.array(text),
  limitations: z.array(text),
  asOf: text,
});
const evidence = obj({
  answer: text,
  coverage,
  outcome: z.enum(["partial", "unavailable", "grounded", "no_evidence"]),
  citations: z.array(
    obj({
      id,
      kind: text,
      title: text,
      excerpt: text,
      locator: obj({}),
      observedAt: text,
    }),
  ),
});
const queued = obj({ queued: bool });
export const resultSchemas: Record<Action, z.ZodType> = {
  "chat.help": z.array(obj({ action: id, tool: text, description: text })),
  "chat.navigate": obj({ hash: text, tab: text }),
  "chat.cancel": obj({ turnId: id, state: z.literal("cancelled") }),
  "calendar.agenda": obj({ timezone: text, events: z.array(event) }),
  "calendar.find": obj({ events: z.array(event), coverage }),
  "calendar.freeSlots": obj({
    slots: z.array(obj({ start: text, end: text })),
    coverage,
    timezone: text,
  }),
  "calendar.detail": event,
  "calendar.pending": z.array(event),
  "calendar.confirm": review,
  "calendar.dismiss": review,
  "calendar.create": proposal,
  "calendar.update": proposal,
  "calendar.cancel": proposal,
  "menu.show": obj({
    timezone: text,
    meals: z.array(obj({ weekday: text, meal: text, items: z.array(text) })),
  }),
  "todo.list": z.array(
    obj({ id, title: text, account: id, status: text, priority: text }),
  ),
  "todo.create": proposal,
  "todo.update": proposal,
  "todo.reopen": proposal,
  "todo.complete": proposal,
  "mail.find": obj({
    items: z.array(message),
    coverage,
    nextCursor: text.nullable(),
  }),
  "mail.count": obj({ count, unit: text, coverage }),
  "mail.thread": obj({ messages: z.array(message), coverage }),
  "mail.addresses": z.array(obj({ address: text, lastSeenAt: text })),
  "mail.source": message.extend({
    attachments: z.array(obj({ id, name: text, available: bool })),
  }),
  "mail.setRead": obj({ messageId: id, read: bool }),
  "mail.archive": obj({ messageId: id, archived: bool }),
  "mail.compose": draft,
  "mail.forwardDraft": draft,
  "mail.editDraft": draft,
  "mail.getDraft": draft,
  "mail.listDrafts": z.array(
    obj({ draftId: id, subject: text, version: id, updatedAt: text }),
  ),
  "mail.sendDraft": obj({
    draftId: id,
    status: z.literal("submitted"),
    providerRef: text.nullable(),
  }),
  "reply.draft": proposal,
  "sorter.list": obj({
    snapshotId: id,
    items: z.array(obj({ id, subject: text, account: id })),
  }),
  "sorter.trash": sorter,
  "sorter.keep": sorter,
  "sorter.trashAll": obj({ queued: count, skipped: count, requested: count }),
  "verification.today": z.array(notice),
  "verification.show": notice,
  "verification.open": notice,
  "verification.copy": notice,
  "accountAction.list": z.array(
    obj({ organization: text, count, lastReceivedAt: text }),
  ),
  "files.roots": z.array(obj({ root: id })),
  "files.saveNote": proposal,
  "files.saveAttachment": proposal,
  "github.repos": z.array(
    obj({ repo: id, issuesEnabled: bool, localCommitEnabled: bool }),
  ),
  "github.createIssue": proposal,
  "github.commitStaged": proposal,
  "review.list": z.array(proposal),
  "review.detail": proposal,
  "review.edit": proposal,
  "review.dismiss": proposal,
  "review.approve": queued.extend({ proposal }),
  "review.enqueueApproved": queued.extend({ id, status: text }),
  "connections.list": z.array(
    obj({
      account: id,
      provider: id,
      connected: bool,
      reconnectRequired: bool,
      permissionsUpdateRequired: bool,
    }),
  ),
  "connections.authorize": obj({ account: id, provider: id, state: text }),
  "ollama.models": obj({ available: z.array(text), readiness: text }),
  "ollama.select": obj({ preferred: text.nullable() }),
  "sync.status": obj({ backend: text, polling: bool, intervalSeconds: count }),
  "sync.jobs": z.array(
    obj({
      kind: id,
      target: text,
      attempts: count,
      availableAt: text,
      reconnectRequired: bool,
    }),
  ),
  "sync.now": queued,
  "sync.rescan": queued,
  "search.web": evidence,
  "search.documents": evidence,
};
