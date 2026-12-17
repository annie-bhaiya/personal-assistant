import { z } from "zod";
const str = z.string().trim().min(1).max(350),
  text = z.string().trim().min(1).max(10000);
const time = z.iso.datetime({ offset: true }),
  date = z.iso.date(),
  address = z.email(),
  addresses = z.array(address).min(1).max(100);
const range = z
  .strictObject({ from: time, to: time })
  .refine(
    (r) =>
      Date.parse(r.to) > Date.parse(r.from) &&
      Date.parse(r.to) - Date.parse(r.from) <= 93 * 86400000,
    "Choose an increasing range of at most 93 days",
  );
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const account = address,
  source = z.enum(["google", "invitation", "email", "meal"]),
  weekdays = z
    .array(z.enum(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]))
    .min(1);
const priority = z.enum(["low", "medium", "high"]),
  title = str.max(200);
const task = {
  title,
  due_at: time.nullable(),
  priority,
  project_tag: str.max(100).nullable(),
};
const event = {
  title,
  start: time,
  end: time,
  all_day: z.boolean(),
  location: str.nullable(),
};
const filters = z
  .strictObject({
    from: addresses,
    to: addresses,
    cc: addresses,
    range,
    subjectContains: str,
    bodyPhrase: str,
    excludePhrases: z.array(str).min(1),
    read: z.boolean(),
    hasAttachment: z.boolean(),
    filenameSuffix: str,
  })
  .partial();
const compose = {
  bodyText: text,
  subject: z
    .string()
    .max(300)
    .regex(/^[^\r\n]*$/),
  to: z.array(address).max(100),
  cc: z.array(address).max(100),
  bcc: z.array(address).max(100),
  attachments: z
    .array(z.strictObject({ messageId: str, attachmentId: str, name: str }))
    .max(8),
};
const changes = (fields: z.ZodRawShape) =>
  z
    .strictObject(fields)
    .partial()
    .refine((x) => Object.keys(x).length > 0);
const mailbox = { account: account.optional() },
  mail = { account, messageId: str },
  draft = { account, draftId: str },
  proposal = { id: str },
  notice = { noticeId: str },
  candidate = { eventId: str },
  todo = { account, todo_id: str },
  target = { account, target_event_id: str };
const content = { account, root: str, relative_path: str };
const search = { account, filters, wholeMailbox: z.boolean().optional() };
export const mealNames = ["breakfast", "lunch", "dinner"] as const;
const inputs = {
  "chat.help": { tool: str.optional() },
  "chat.navigate": {
    tab: z.enum(["calendar", "review", "connections", "chat"]),
  },
  "chat.cancel": { turnId: str },
  "calendar.agenda": { range, ...mailbox, source: source.optional() },
  "calendar.find": {
    range,
    ...mailbox,
    source: source.optional(),
    titleContains: str.optional(),
    query: str.optional(),
    locationContains: str.optional(),
    weekdays: weekdays.optional(),
    order: z.enum(["earliest", "latest"]).optional(),
  },
  "calendar.freeSlots": {
    range,
    accounts: addresses,
    minutes: z.int().positive().max(1440),
    weekdays: weekdays.optional(),
    window: z
      .strictObject({ from: clock, to: clock })
      .refine((w) => w.from < w.to),
    limit: z.int().min(1).max(100).optional(),
  },
  "calendar.detail": candidate,
  "calendar.pending": mailbox,
  "calendar.confirm": candidate,
  "calendar.dismiss": candidate,
  "calendar.create": { account, ...event, location: event.location.optional() },
  "calendar.update": { ...target, changes: changes(event) },
  "calendar.cancel": target,
  "menu.show": {
    date: date.optional(),
    meal: z.enum(mealNames).optional(),
  },
  "todo.list": {
    ...mailbox,
    status: z.enum(["open", "completed"]).optional(),
    query: str.optional(),
    dueBefore: time.optional(),
    dueOnOrAfter: time.optional(),
    priority: priority.optional(),
    project_tag: str.optional(),
  },
  "todo.create": {
    account,
    title,
    due_at: task.due_at.optional(),
    priority: priority.optional(),
    project_tag: task.project_tag.optional(),
  },
  "todo.update": { ...todo, changes: changes(task) },
  "todo.reopen": todo,
  "todo.complete": todo,
  "mail.find": {
    ...search,
    limit: z.int().min(1).max(50).optional(),
    order: z.enum(["newest", "oldest"]).optional(),
    cursor: str.optional(),
  },
  "mail.count": { ...search, unit: z.enum(["messages", "threads"]) },
  "mail.thread": { account, threadId: str },
  "mail.addresses": { account, name: str },
  "mail.setRead": { ...mail, read: z.boolean() },
  "mail.archive": mail,
  "mail.source": mail,
  "reply.draft": {
    ...mail,
    evidence: str,
    subject: title,
    body_markdown: text,
    purpose: z.enum(["personal_connection", "personal_follow_up"]),
  },
  "mail.compose": {
    account,
    ...z.strictObject(compose).partial().shape,
    bodyText: text,
  },
  "mail.forwardDraft": {
    ...mail,
    to: addresses,
    note: text.optional(),
    attachments: compose.attachments.optional(),
  },
  "mail.listDrafts": {
    account,
    subjectContains: str.optional(),
    recipient: address.optional(),
  },
  "mail.getDraft": draft,
  "mail.editDraft": { ...draft, changes: changes(compose) },
  "mail.sendDraft": draft,
  "sorter.list": mailbox,
  "sorter.keep": { messageId: str },
  "sorter.trash": { messageId: str },
  "sorter.trashAll": { snapshotId: str },
  "verification.today": { ...mailbox, organization: str.optional() },
  "verification.show": notice,
  "verification.copy": notice,
  "verification.open": notice,
  "accountAction.list": {
    organization: str.optional(),
    group: z.enum(["assigned", "unassigned"]).optional(),
  },
  "files.roots": {},
  "files.saveNote": { ...content, markdown_content: text },
  "files.saveAttachment": {
    ...content,
    messageId: str,
    evidence: str,
    source_attachment: str,
  },
  "github.repos": {},
  "github.createIssue": { account, repo: str, title, summary: text },
  "github.commitStaged": { account, repo: str, branch: str, summary: title },
  "review.list": {
    ...mailbox,
    domain: z
      .enum(["calendar", "todo", "reply", "local_file", "github"])
      .optional(),
    status: z
      .enum([
        "review",
        "edited",
        "approved",
        "executing",
        "executed",
        "dismissed",
        "failed",
        "execution_uncertain",
      ])
      .optional(),
  },
  "review.detail": proposal,
  "review.edit": {
    ...proposal,
    changes: z
      .record(str, z.unknown())
      .refine((x) => Object.keys(x).length > 0),
  },
  "review.approve": proposal,
  "review.dismiss": proposal,
  "review.enqueueApproved": proposal,
  "connections.list": mailbox,
  "connections.authorize": { account },
  "ollama.models": {},
  "ollama.select": { model: str.nullable() },
  "sync.status": {},
  "sync.jobs": { ...mailbox, kind: str.optional() },
  "sync.now": {},
  "sync.rescan": {},
  "search.web": {
    query: str,
    domains: z.array(z.hostname()).optional(),
    publishedAfter: date.optional(),
  },
  "search.documents": {
    query: str,
    collectionIds: z.array(str).optional(),
    documentIds: z.array(str).optional(),
  },
};
export type Action = keyof typeof inputs;
const metadata: Record<Action, [string, boolean, string, string, string]> = {
  "chat.help": [
    "discover commands",
    false,
    "None",
    "read",
    "`[{action,tool,description,inputs,output,interaction}]` as selectable commands",
  ],
  "chat.navigate": [
    "open a dashboard view",
    false,
    "Choice",
    "read",
    "`{tab,hash}` as same-origin navigation",
  ],
  "chat.cancel": [
    "abandon a pending question or confirmation",
    false,
    "Choice",
    "read",
    '`{turnId,state:"cancelled"}` inline. Available before dispatch.',
  ],
  "calendar.agenda": [
    "day, week or date-range schedule",
    false,
    "Scope",
    "read",
    "`{timezone,events:[Event]}` in chronological order with day headings",
  ],
  "calendar.find": [
    "filter event occurrences",
    false,
    "Scope",
    "read",
    "`{events:[Event],coverage}` as dated occurrences with IDs",
  ],
  "calendar.freeSlots": [
    "find continuous free time",
    false,
    "Scope",
    "read",
    "`{slots:[{start:time,end:time}],timezone,coverage}` as earliest nonoverlapping slots of requested length. Subtract the union of confirmed busy intervals, excluding transparent meals.",
  ],
  "calendar.detail": [
    "inspect one occurrence",
    false,
    "Choice",
    "read",
    "`Event` detail card with source and status",
  ],
  "calendar.pending": [
    "list invitation and legacy email candidates",
    false,
    "None",
    "read",
    "`[Event]` as review cards with eligible decisions",
  ],
  "calendar.confirm": [
    "accept a candidate locally",
    true,
    "Choice",
    "confirm",
    '`{eventId,status,proposalId?,publication:"queued"/"awaiting_execution"}` as receipt. A proposal-backed event follows proposal approval.',
  ],
  "calendar.dismiss": [
    "dismiss a candidate locally",
    true,
    "Choice",
    "confirm",
    '`{eventId,status:"dismissed"}` as review receipt',
  ],
  "calendar.create": [
    "propose an event",
    true,
    "Editor",
    "prepare",
    "`Proposal` card with interval and conflicts",
  ],
  "calendar.update": [
    "propose changes",
    true,
    "Editor",
    "prepare",
    "`Proposal` card with current and proposed event fields",
  ],
  "calendar.cancel": [
    "propose cancellation",
    true,
    "Choice",
    "prepare",
    "`Proposal` card naming the event and affected published copy",
  ],
  "menu.show": [
    "show a meal, day or weekly menu",
    false,
    "None",
    "read",
    "`{timezone,meals:[{weekday,meal,startLocal,endLocal,items:[string]}]}` grouped by day",
  ],
  "todo.list": [
    "show or find local tasks",
    false,
    "None",
    "read",
    "`[{id,account,title,status,due_at:time/null,priority,project_tag:string/null}]` as task rows",
  ],
  "todo.create": [
    "propose a task",
    true,
    "Editor",
    "prepare",
    "`Proposal` card with task and due date",
  ],
  "todo.update": [
    "reschedule, reprioritize, rename or retag an open task",
    true,
    "Editor",
    "prepare",
    "`Proposal` card showing previous and new values",
  ],
  "todo.reopen": [
    "return a completed task to the open list",
    true,
    "Choice",
    "prepare",
    "`Proposal` naming the task and proposed open state",
  ],
  "todo.complete": [
    "propose completion",
    true,
    "Choice",
    "prepare",
    "`Proposal` card naming the exact task",
  ],
  "mail.find": [
    "search local mail",
    false,
    "Scope",
    "read",
    "`{items:[{messageId,threadId,subject,sender,receivedAt:time,excerpt}],nextCursor:string/null,coverage}` as source cards",
  ],
  "mail.count": [
    "count matching mail or threads",
    false,
    "Scope",
    "read",
    "`{count:integer,unit,coverage}` as a count over the full scoped index",
  ],
  "mail.thread": [
    "read a conversation or summarize its decisions",
    false,
    "Choice",
    "read",
    "`{messages:[{messageId,sender,receivedAt:time,excerpt}],coverage}` chronologically. A generated summary cites message IDs.",
  ],
  "mail.addresses": [
    "resolve a recipient name",
    false,
    "Scope",
    "read",
    "`[{displayName,address,lastSeenAt:time}]` as address choices. Ask the owner for an address when there are no matches.",
  ],
  "mail.setRead": [
    "mark a selected message read or unread",
    true,
    "Editor",
    "confirm",
    "`{messageId,read:boolean}` from verified provider state",
  ],
  "mail.archive": [
    "remove a selected message from the inbox",
    true,
    "Choice",
    "confirm",
    "`{messageId,archived:boolean}` as provider receipt",
  ],
  "mail.source": [
    "inspect evidence or select an attachment",
    false,
    "Choice",
    "read",
    "`{messageId,sender,subject,excerpt,attachments:[{id,name,available:boolean}]}` as a source card with attachment choices",
  ],
  "reply.draft": [
    "prepare a reply to an eligible individual",
    true,
    "Compose",
    "prepare",
    "`Proposal` card with mailbox, recipient, subject and editable body. Successful execution returns the provider draft reference.",
  ],
  "mail.compose": [
    "create a new standalone mailbox draft",
    true,
    "Compose",
    "confirm",
    "`Draft` card with sender, recipients, subject, body and attachment names",
  ],
  "mail.forwardDraft": [
    "prepare a forward from selected mail",
    true,
    "Compose",
    "confirm",
    "`Draft` card with forwarded content and destination",
  ],
  "mail.listDrafts": [
    "find a saved draft",
    false,
    "Choice",
    "read",
    "`[{draftId,version,subject,to:[address],updatedAt:time}]` as draft choices, newest first",
  ],
  "mail.getDraft": [
    "inspect the current draft",
    false,
    "Choice",
    "read",
    "`Draft` detail card",
  ],
  "mail.editDraft": [
    "revise a saved draft",
    true,
    "Editor",
    "confirm",
    "Updated `Draft` with a new version",
  ],
  "mail.sendDraft": [
    "send one reviewed draft",
    true,
    "Compose",
    "confirm",
    "`{draftId,status:submitted/uncertain,providerRef:string/null}` as submission receipt. Delivery and reading are separate facts.",
  ],
  "sorter.list": [
    "inspect the review queue",
    false,
    "None",
    "read",
    "`{snapshotId,items:[{id,account,sender,subject,excerpt,status}]}` as selectable review cards",
  ],
  "sorter.keep": [
    "keep one reviewed message",
    true,
    "Choice",
    "confirm",
    '`{messageId,status:"kept"}` inline',
  ],
  "sorter.trash": [
    "move one reviewed message to Trash",
    true,
    "Choice",
    "confirm",
    '`{messageId,status:"queued"}` as a worker receipt',
  ],
  "sorter.trashAll": [
    "Remove all displayed messages",
    true,
    "Choice",
    "confirm",
    "`{requested:integer,queued:integer,skipped:integer}` as a bulk receipt",
  ],
  "verification.today": [
    "list today’s notices",
    false,
    "None",
    "read",
    "`[{noticeId,organization,receivedAt:time,hasCode:boolean,hasLink:boolean}]` as private result cards",
  ],
  "verification.show": [
    "reveal a notice",
    false,
    "Choice",
    "browser",
    "Private card `{noticeId,code?:string,link?:httpsURL}`. Show issuer, destination hostname and available controls.",
  ],
  "verification.copy": [
    "copy a code",
    true,
    "Choice",
    "browser",
    "`{noticeId,copied:boolean}` as clipboard feedback",
  ],
  "verification.open": [
    "follow a confirmation link",
    true,
    "Choice",
    "browser",
    "`{noticeId,opened:boolean}` as browser handoff feedback",
  ],
  "accountAction.list": [
    "review organization notices",
    false,
    "None",
    "read",
    "`[{organization,identifier:string/null,count:integer,lastReceivedAt:time}]` grouped by organization with unassigned notices identified",
  ],
  "files.roots": [
    "discover allowed save destinations",
    false,
    "None",
    "read",
    "`[{root}]` as selectable aliases",
  ],
  "files.saveNote": [
    "save Markdown",
    true,
    "Destination",
    "prepare",
    "`Proposal` card with destination and content preview",
  ],
  "files.saveAttachment": [
    "save one source attachment",
    true,
    "Destination",
    "prepare",
    "`Proposal` card with source filename and destination",
  ],
  "github.repos": [
    "discover allowed repositories",
    false,
    "None",
    "read",
    "`[{repo,issuesEnabled:boolean,localCommitEnabled:boolean}]` as repository choices",
  ],
  "github.createIssue": [
    "file an issue",
    true,
    "Destination",
    "prepare",
    "`Proposal` card with repository, issue title and body",
  ],
  "github.commitStaged": [
    "commit the currently staged index locally",
    true,
    "Destination",
    "prepare",
    "`Proposal` card with staged paths, index fingerprint, branch and commit message. Execution returns the local commit reference.",
  ],
  "review.list": [
    "find proposals",
    false,
    "None",
    "read",
    "`[Proposal]` as compact cards",
  ],
  "review.detail": [
    "inspect evidence, policy checks and execution",
    false,
    "Choice",
    "read",
    "`Proposal` with expanded payload, source, conflicts and receipt",
  ],
  "review.edit": [
    "revise fields",
    true,
    "Editor",
    "confirm",
    "`Proposal` with status edited and a new version. Requires fresh approval.",
  ],
  "review.dismiss": [
    "dismiss the proposal",
    true,
    "Choice",
    "confirm",
    "`Proposal` with status dismissed",
  ],
  "review.approve": [
    "approve and enqueue",
    true,
    "Choice",
    "confirm",
    "`{proposal:Proposal,queued:boolean}` as receipt. Approval already enqueues execution.",
  ],
  "review.enqueueApproved": [
    "resume an approved operation",
    true,
    "Choice",
    "confirm",
    "`{id,status,queued:boolean}` as receipt. Only eligible in approved state.",
  ],
  "connections.list": [
    "inspect configured accounts",
    false,
    "None",
    "read",
    "`[{account,provider,connected:boolean,reconnectRequired:boolean,permissionsUpdateRequired:boolean}]` as connection cards",
  ],
  "connections.authorize": [
    "connect, reconnect or update permissions",
    true,
    "Choice",
    "browser",
    '`{account,provider,state:"awaiting_consent"}` plus a private one-time provider button. Refresh the connection card after the normal OAuth callback.',
  ],
  "ollama.models": [
    "show available chat models and readiness",
    false,
    "None",
    "read",
    "`{readiness,available:[name],preferred:string/null,active:string/null}` as model picker with Automatic",
  ],
  "ollama.select": [
    "switch model or choose Automatic",
    true,
    "Choice",
    "confirm",
    "`{preferred:string/null,active:string/null,readiness}` after refreshing status",
  ],
  "sync.status": [
    "check backend, inference and polling",
    false,
    "None",
    "read",
    "`{backend,polling,intervalSeconds:integer,extractor,activeModel:string/null}` as service status",
  ],
  "sync.jobs": [
    "inspect queued, retrying or paused work",
    false,
    "None",
    "read",
    "`[{kind,target,attempts:integer,availableAt:time,lastError:string/null,reconnectRequired:boolean}]` as activity rows. Target may be a mailbox, message or proposal.",
  ],
  "sync.now": [
    "request immediate sync",
    true,
    "None",
    "confirm",
    "`{queued:true}` as sync acknowledgement",
  ],
  "sync.rescan": [
    "rescan recent email text",
    true,
    "None",
    "confirm",
    "`{queued:true}` as rescan acknowledgement, with readiness failures shown inline",
  ],
  "search.web": [
    "research public sources",
    false,
    "Scope",
    "read",
    "`EvidenceResult` with numbered links, publishers, dates and coverage",
  ],
  "search.documents": [
    "search owner documents",
    false,
    "Scope",
    "read",
    "`EvidenceResult` with document revision, page or section, excerpt and coverage",
  ],
};
export const actions = Object.keys(inputs) as Action[];
export const registry = actions.map((action) => {
  const [description, write, dialog, interaction, output] = metadata[action];
  const schema = z.strictObject(inputs[action]);
  return {
    action,
    tool: action.split(".")[0],
    description,
    write,
    dialog,
    interaction,
    output,
    inputs: z.toJSONSchema(schema, { io: "input" }),
  };
});
export function validate(
  action: Action,
  values: unknown,
  preparingSend = false,
) {
  if (action === "mail.compose" && preparingSend)
    return z
      .strictObject({
        ...inputs["mail.compose"],
        subject: compose.subject.refine((value) => !!value.trim()),
        to: addresses,
      })
      .safeParse(values);
  const schema = z.strictObject(inputs[action]);
  return schema.safeParse(values);
}
export const routeSchema = z.discriminatedUnion("mode", [
  z.strictObject({
    mode: z.literal("answer"),
    text: z.string().min(1).max(12000),
  }),
  z.strictObject({
    mode: z.literal("clarify"),
    question: str,
    choices: z.array(str).max(8),
  }),
  z.strictObject({
    mode: z.literal("tools"),
    text: z.string().max(4000).optional(),
    steps: z
      .array(
        z.strictObject({
          action: z.enum(actions),
          args: z.record(z.string(), z.unknown()),
          dependsOn: z.array(z.int().nonnegative()).max(7),
          ordinal: z.int().min(1).optional(),
        }),
      )
      .min(1)
      .max(8),
  }),
]);
export const claimsSchema = z.strictObject({
  claims: z
    .array(z.strictObject({ id: str, quote: z.string().min(4).max(600) }))
    .max(8),
});
