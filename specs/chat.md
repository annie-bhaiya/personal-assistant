# Chat tab and tool action contracts

**Status:** Proposed v1. Add **Chat** at `#chat` alongside Calendar, Review and Connections. The owner can ask “What’s on tomorrow?”, follow up with “Show the invitation for the second meeting”, and decide what to do using the same records and approval rules as the rest of the dashboard.

The tables classify the original 62 actions. Two retrieval actions extend that registry to 64. A row is one callable action. Synonyms, date shortcuts, follow-ups and combinations resolve to these IDs. Help is generated from this registry. The routing decision applies to every turn. Only the tool branch uses the action registry.

## Implementation map

| What you are implementing | Where the decisions live |
| --- | --- |
| Chat action IDs, required inputs, result shapes, effect classes and approval behavior | This file contains the registry, worked queries and delivery sequence. |
| Transcript, New chat with inherited history, composer, source controls and missing-input dialogs | [Chat interaction design](chat-design.md) |
| Web and document search contracts, citation locators and partial answers shown to the owner | [Chat retrieval specification](chat-retrieval.md) |
| Shared indexing and retrieval backend, source permissions, versioned embeddings, ranking, caches and evaluation | [RAG implementation plan](../docs/RAG-impl.md) |
| Runtime routing, model budgets, durable steps, confirmation checks, dispatch, receipts and recovery | [Harness implementation plan](../docs/harness-impl.md) |
| Changes to background Gmail and Outlook analysis that shares this infrastructure | [Incoming-mail agent updates](update-mail-agents.md) |

## How a turn works

```mermaid
flowchart LR
  start(["Open or start a chat"]) --> context["Load owner history and resolve references"]
  context --> intent{"Does this turn need a tool?"}
  intent -->|"No"| plain(["Answer directly"])
  intent -->|"Unclear"| ask["Ask one clarification"]
  ask --> intent
  intent -->|"Yes"| inputs{"Required inputs resolved?"}
  inputs -->|"Missing or ambiguous"| dialog["Collect only missing fields"]
  dialog --> inputs
  inputs -->|"Complete"| effect{"Registered effect?"}
  effect -->|"Requires writing"| preview["Show exact effect inline"]
  preview -->|"Confirm"| write["Revalidate and dispatch once"]
  preview -->|"Cancel"| stop(["Discard preview"])
  write --> receipt(["Show receipt or job status"])
  effect -->|"Read-only"| read{"Source needed?"}
  read -->|"App records"| card(["Show scoped result"])
  read -->|"Public web"| web["Search and fetch public sources"]
  read -->|"Local documents"| doc["Retrieve authorized document passages"]
  web --> evidence["Rank passages and verify citations"]
  doc --> evidence
  evidence --> grounded(["Answer with source links or report gaps"])
```

The editable diagram, **Chat v3 — context, retrieval and confirmed actions**, is on the [Personal Assistant architecture board](https://www.figma.com/board/a8noLPb7fhWlLi1VfoJKG4).

## Decide whether to use a tool

Evaluate each independent part of the request using the owner's words, the current conversation and the static registry. The router has no mailbox, database or provider access. Return one of three decisions before dispatch.

| Decision | When to choose it | What Chat returns |
| --- | --- | --- |
| Answer | General knowledge, brainstorming, rewriting supplied text, hypothetical instructions, or a question fully answered by an already visible nonsecret result | `{mode:"answer",text:markdown}` from the local LLM. Zero tool calls. Attribute reused results to their displayed snapshot. |
| Clarify | The choice between advice, reading records and taking action would change the outcome | `{mode:"clarify",question,choices:[string]}`. Zero tool calls until the intent is clear. |
| Use tools | A requested fact requires fresh or unseen app data, public web evidence or private document passages, or the owner wants an app artifact, navigation or state change | `{mode:"tools",steps:[{action,args,dependsOn:[stepIndex]}]}`. Validate each registered step on the backend. Return the action envelopes below. |

“Write a short introduction to a professor” returns editable wording in Chat. “Save that as a draft in my work mailbox” needs the compose tool. “Email it to Maya” needs a resolved address, the sender account and a send confirmation. “Draft an email” alone defaults to text in Chat. A selected mailbox draft or an explicit “in Gmail” establishes the destination. “What is Bcc?” always takes the answer path. “Which addresses are Bcc’d on my latest draft?” requires a scoped mailbox read.

For mixed requests, answer the general part immediately and use only the tools required for the remaining part. A request for current information outside the registry gets a plain explanation of the coverage limit. The router must never present a guessed personal fact as a lookup. When Ollama is unavailable, return the inference status for free-text questions and keep explicit tool forms usable.

## Reading the contracts

- **Input.** Each row specifies a JSON object. Fields are required unless marked `?`. Unqualified field names are strings. `id` fields are opaque references resolved by the backend. `account` means a configured mailbox address. `time` means an ISO 8601 timestamp with offset, `date` means YYYY-MM-DD, and `range` means `{from:time,to:time}` with an exclusive end, increasing and at most 93 days. Resolve relative dates in Asia/Kolkata and show the resolved dates to the owner.
- **Output.** Return `{action, state, data}` as JSON. The last column specifies the success data and its UI representation. Brackets denote arrays. An empty list is a successful read. Lists that can be truncated additionally return `truncated:boolean`. Show the scope and truncation before making any claim about “all”.
- **Turn states.** Use `result`, `clarify`, `preview`, `queued`, or `error`. A clarification returns `{fields:[name],choices:[{id,label}]}`. A preview returns `{token,action,args,summary,expiresAt:time}`. Errors return `{code,message,recoveryAction?:actionId}`. A queued result acknowledges scheduling. Completion requires a verified execution record or provider receipt.
- **Interaction.** Fully resolved reads run immediately. Every row marked **requires writing** needs an explicit inline confirmation, including proposal creation and browser side effects. **Prepare** builds an ephemeral preview. Confirming “Save proposal” persists the pending proposal. Approving its execution is a separate write. **Confirm** means an explicit owner click on the exact preview before dispatch. **Browser** requires an owner gesture in the dashboard. Cancel discards a preview. Resolve “it”, “second”, or “all these” only against an identifiable result set visible in the current or inherited transcript. Ask for a choice whenever the target or mailbox is ambiguous.
- **Structured entry.** A tool picker in Chat accepts the same fields as natural language. The local Ollama model may propose registered actions and arguments. The backend owns resolution, validation and dispatch. If inference is unavailable, keep the picker, reads and review controls usable.
- **Scope.** For a compound request, show ordered steps and individual results. Resolve dependent steps only after their prerequisite succeeds. Each mutation retains its own confirmation. “List my tasks and complete the first” therefore shows the selected task before completion.

## Input dialogs and confirmations

Use the effect and dialog columns as dispatcher metadata. A dialog type is a fallback when a required field cannot be resolved. Bind fields from the current request first, then explicit selections and unambiguous prior context. Apply declared defaults, validate scope and refresh stale versions. Never ask for backend-derived versions, IDs, origin or receipts as raw text. Resolve them from the selected record. Treat conflicts and ambiguous references as missing inputs.

| Inputs | Effect | Interaction |
| --- | --- | --- |
| Complete | read-only | Run and render the result immediately. |
| Incomplete | read-only | Show only unresolved fields. Submit runs the read directly. |
| Complete | requires writing | Skip the input dialog. Show an inline preview with a specific confirmation button and Cancel. |
| Incomplete | requires writing | Collect only missing fields. Then show the same inline confirmation. Submitting the form alone cannot authorize a write. |

**None** means all inputs are optional, have defaults, or come from app state. **Choice** resolves a record, account, model, draft, or displayed set. **Scope** collects query, time window, source, or filter fields. **Editor** collects required structured values or changes. **Compose** resolves mail content, recipients and attachments. **Destination** resolves a file root, relative path, repository or branch. Each can embed an account or record picker when needed. A missing service, permission or deleted record returns a recovery state. An impossible selection never opens an empty form.

Classification follows the user-visible effect. Transient navigation and cancelling an undispatched preview are read-only. Copy writes to the clipboard, and opening a verification link can consume it at the provider, so both require confirmation. For these and OAuth, the labeled confirmation click supplies the browser gesture. Revealing a code is a private read with a reveal gesture and zero approval prompts. A confirmation for a write expires with its preview. Inherited messages and prior approvals cannot authorize new writes.

See the [Chat interaction design](chat-design.md) for layouts and the [retrieval plan](chat-retrieval.md) for evidence and citation contracts.

## Chat and navigation

| Action | Effect | Input dialog | Required input and options | Success data and presentation |
| --- | --- | --- | --- | --- |
| `chat.help` — discover commands | read-only | None | `{tool?:string}` | `[{action,tool,description,inputs,output,interaction}]` as selectable commands |
| `chat.navigate` — open a dashboard view | read-only | Choice | `{tab:calendar/review/connections/chat}` | `{tab,hash}` as same-origin navigation |
| `chat.cancel` — abandon a pending question or confirmation | read-only | Choice | `{turnId}` from current session | `{turnId,state:"cancelled"}` inline. Available before dispatch. |

## Calendar and invitation review

An `Event` card contains `{id,title,start:time,end:time,allDay:boolean,source,status,account?,location?,description?}`. Use the source label on every card. Google primary calendar and meal entries are read-only. Confirmed copies publish to the Personal Assistant calendar with attendees omitted and notifications suppressed.

| Action | Effect | Input dialog | Required input and options | Success data and presentation |
| --- | --- | --- | --- | --- |
| `calendar.agenda` — day, week or date-range schedule | read-only | Scope | `{range,account?,source?:google/invitation/email/meal}` | `{timezone,events:[Event]}` in chronological order with day headings |
| `calendar.find` — filter event occurrences | read-only | Scope | `{range,account?,source?,query?,titleContains?,locationContains?,weekdays?:[weekday],order?:earliest/latest}` | `{events:[Event],coverage}` as dated occurrences with IDs |
| `calendar.freeSlots` — find continuous free time | read-only | Scope | `{range,accounts:[account],minutes:positiveInteger,weekdays?:[weekday],window:{from:HH:mm,to:HH:mm},limit?:integer}` | `{slots:[{start:time,end:time}],timezone,coverage}` as earliest nonoverlapping slots of requested length. Subtract the union of confirmed busy intervals, excluding transparent meals. |
| `calendar.detail` — inspect one occurrence | read-only | Choice | `{eventId}` from agenda or review | `Event` detail card with source and status |
| `calendar.pending` — list invitation and legacy email candidates | read-only | None | `{account?}` | `[Event]` as review cards with eligible decisions |
| `calendar.confirm` — accept a candidate locally | requires writing | Choice | Confirm `{eventId}`. Show target and conflicts. Recurring invitations stay in review. | `{eventId,status,proposalId?,publication:"queued"/"awaiting_execution"}` as receipt. A proposal-backed event follows proposal approval. |
| `calendar.dismiss` — dismiss a candidate locally | requires writing | Choice | Confirm `{eventId}` | `{eventId,status:"dismissed"}` as review receipt |
| `calendar.create` — propose an event | requires writing | Editor | Prepare `{origin,title,start:time,end:time,all_day:boolean,location?:string}` | `Proposal` card with interval and conflicts |
| `calendar.update` — propose changes | requires writing | Editor | Prepare `{origin,target_event_id,changes:{title?,start?:time,end?:time,all_day?:boolean,location?:string/null}}` with at least one change | `Proposal` card with current and proposed event fields |
| `calendar.cancel` — propose cancellation | requires writing | Choice | Prepare `{origin,target_event_id}` | `Proposal` card naming the event and affected published copy |

Update and cancel target a confirmed assistant-managed event in the same mailbox. Merge changes into the full validated event payload before preview. Keep the backend’s seven-day event duration limit and local-midnight boundaries for all-day events. Confirming an invitation records a local scheduling decision. Provider RSVP is outside this contract.

## Mess menu

| Action | Effect | Input dialog | Required input and options | Success data and presentation |
| --- | --- | --- | --- | --- |
| `menu.show` — show a meal, day or weekly menu | read-only | None | `{date?:date,meal?:breakfast/lunch/dinner}`. Omit date for the full recurring week. | `{timezone,meals:[{weekday,meal,startLocal,endLocal,items:[string]}]}` grouped by day |

## Tasks

| Action | Effect | Input dialog | Required input and options | Success data and presentation |
| --- | --- | --- | --- | --- |
| `todo.list` — show or find local tasks | read-only | None | `{account?,status?:open/completed,query?,dueBefore?:time,dueOnOrAfter?:time,priority?:low/medium/high,project_tag?}` | `[{id,account,title,status,due_at:time/null,priority,project_tag:string/null}]` as task rows |
| `todo.create` — propose a task | requires writing | Editor | Prepare `{origin,title,due_at?:time,priority?:low/medium/high,project_tag?}`. Default priority medium, absent date and project null. | `Proposal` card with task and due date |
| `todo.update` — reschedule, reprioritize, rename or retag an open task | requires writing | Editor | Prepare `{origin,todo_id,changes:{title?,due_at?:time/null,priority?:low/medium/high,project_tag?:string/null}}` with at least one change | `Proposal` card showing previous and new values |
| `todo.reopen` — return a completed task to the open list | requires writing | Choice | Prepare `{origin,todo_id}` for a completed task in the same account | `Proposal` naming the task and proposed open state |
| `todo.complete` — propose completion | requires writing | Choice | Prepare `{origin,todo_id}` for an open task in the selected mailbox | `Proposal` card naming the exact task |

## Mail lookup and reply drafts

| Action | Effect | Input dialog | Required input and options | Success data and presentation |
| --- | --- | --- | --- | --- |
| `mail.find` — search local mail | read-only | Scope | `{account,filters:MailFilter,order?:newest/oldest,limit?:integer,cursor?}`. Limit 1–50, default 10. | `{items:[{messageId,threadId,subject,sender,receivedAt:time,excerpt}],nextCursor:string/null,coverage}` as source cards |
| `mail.count` — count matching mail or threads | read-only | Scope | `{account,filters:MailFilter,unit:messages/threads}` | `{count:integer,unit,coverage}` as a count over the full scoped index |
| `mail.thread` — read a conversation or summarize its decisions | read-only | Choice | `{account,threadId}` | `{messages:[{messageId,sender,receivedAt:time,excerpt}],coverage}` chronologically. A generated summary cites message IDs. |
| `mail.addresses` — resolve a recipient name | read-only | Scope | `{account,name}` searched in that mailbox’s indexed correspondents | `[{displayName,address,lastSeenAt:time}]` as address choices. Ask the owner for an address when there are no matches. |
| `mail.setRead` — mark a selected message read or unread | requires writing | Editor | Confirm `{account,messageId,read:boolean}` | `{messageId,read:boolean}` from verified provider state |
| `mail.archive` — remove a selected message from the inbox | requires writing | Choice | Confirm `{account,messageId}` | `{messageId,archived:boolean}` as provider receipt |
| `mail.source` — inspect evidence or select an attachment | read-only | Choice | `{account,messageId}` | `{messageId,sender,subject,excerpt,attachments:[{id,name,available:boolean}]}` as a source card with attachment choices |
| `reply.draft` — prepare a reply to an eligible individual | requires writing | Compose | Prepare `{origin:MailOrigin,subject,body_markdown,purpose:personal_connection/personal_follow_up}`. Backend derives recipient from the source sender. | `Proposal` card with mailbox, recipient, subject and editable body. Successful execution returns the provider draft reference. |

### Outgoing mail

A `Draft` is `{account,draftId,version,to:[address],cc:[address],bcc:[address],subject,bodyText,attachments:[AttachmentRef]}`. An `AttachmentRef` is `{messageId,attachmentId,name}` for an available attachment in the sender mailbox. Resolve recipients to exact email addresses. Preserve To, Cc and Bcc as distinct fields. Draft lists and details are restricted to app-created or app-tracked drafts, including approved reply drafts. Exclude verification secrets from content routed to the model.

| Action | Effect | Input dialog | Required input and options | Success data and presentation |
| --- | --- | --- | --- | --- |
| `mail.compose` — create a new standalone mailbox draft | requires writing | Compose | Confirm `{account,bodyText,subject?,to?:[address],cc?:[address],bcc?:[address],attachments?:[AttachmentRef]}`. Subject defaults to empty and lists to empty. | `Draft` card with sender, recipients, subject, body and attachment names |
| `mail.forwardDraft` — prepare a forward from selected mail | requires writing | Compose | Confirm `{account,messageId,to:[address],note?,attachments?:[AttachmentRef]}`. Show source content and selected attachments. | `Draft` card with forwarded content and destination |
| `mail.listDrafts` — find a saved draft | read-only | Choice | `{account,subjectContains?,recipient?}` | `[{draftId,version,subject,to:[address],updatedAt:time}]` as draft choices, newest first |
| `mail.getDraft` — inspect the current draft | read-only | Choice | `{account,draftId}` | `Draft` detail card |
| `mail.editDraft` — revise a saved draft | requires writing | Editor | Confirm `{account,draftId,version,changes}` with at least one compose field other than account. Supplied lists replace their previous values. | Updated `Draft` with a new version |
| `mail.sendDraft` — send one reviewed draft | requires writing | Compose | Confirm `{account,draftId,version}`. Require at least one valid recipient, subject and body. Show the final content, sender, all recipients and attachments on the Send control. | `{draftId,status:submitted/uncertain,providerRef:string/null}` as submission receipt. Delivery and reading are separate facts. |

An explicit send request may span composing and sending. Creating or approving a draft never authorizes sending it. Recheck provider capability, consent, recipients, attachment identities and content version before dispatch. A changed draft needs a new preview. Persist the send attempt before network I/O. An ambiguous provider response yields an uncertain receipt and blocks automatic resubmission. Use the existing OAuth callback for consent upgrades. Enable each connector operation only after its adapter and actual grants support it. In particular the current Microsoft scope list includes Mail.ReadWrite and omits Mail.Send.

## Mail sorter

| Action | Effect | Input dialog | Required input and options | Success data and presentation |
| --- | --- | --- | --- | --- |
| `sorter.list` — inspect the review queue | read-only | None | `{account?}` | `{snapshotId,items:[{id,account,sender,subject,excerpt,status}]}` as selectable review cards |
| `sorter.keep` — keep one reviewed message | requires writing | Choice | Confirm `{messageId}` | `{messageId,status:"kept"}` inline |
| `sorter.trash` — move one reviewed message to Trash | requires writing | Choice | Confirm `{messageId}` | `{messageId,status:"queued"}` as a worker receipt |
| `sorter.trashAll` — Remove all displayed messages | requires writing | Choice | Confirm `{snapshotId}` from sorter.list. Show count and mailboxes before submission. | `{requested:integer,queued:integer,skipped:integer}` as a bulk receipt |

Bulk removal submits the immutable displayed IDs. Skip already-decided messages and leave new arrivals for the next review. Automatic sorting and expiry of old verification mail continue in the sync worker.

## OTPs and verification

| Action | Effect | Input dialog | Required input and options | Success data and presentation |
| --- | --- | --- | --- | --- |
| `verification.today` — list today’s notices | read-only | None | `{organization?,account?}` | `[{noticeId,organization,receivedAt:time,hasCode:boolean,hasLink:boolean}]` as private result cards |
| `verification.show` — reveal a notice | read-only | Choice | Browser `{noticeId}` | Private card `{noticeId,code?:string,link?:httpsURL}`. Show issuer, destination hostname and available controls. |
| `verification.copy` — copy a code | requires writing | Choice | Browser `{noticeId}` with a current code | `{noticeId,copied:boolean}` as clipboard feedback |
| `verification.open` — follow a confirmation link | requires writing | Choice | Browser `{noticeId}` with a current HTTPS link | `{noticeId,opened:boolean}` as browser handoff feedback |

The private component rechecks today’s Asia/Kolkata window on each reveal, copy and open. It fetches secrets from the same-origin no-store verification endpoint. Keep codes and full URLs out of prompts, messages, logs, durable chat state and tool receipts. A browser handoff reports only that navigation was initiated.

## Account actions

| Action | Effect | Input dialog | Required input and options | Success data and presentation |
| --- | --- | --- | --- | --- |
| `accountAction.list` — review organization notices | read-only | None | `{organization?,group?:assigned/unassigned}` | `[{organization,identifier:string/null,count:integer,lastReceivedAt:time}]` grouped by organization with unassigned notices identified |

Classification of organization notices and OTPs runs during ingestion. These tools present the flags and evidence. Changing an external account’s settings belongs to its provider.

## Local files and GitHub

| Action | Effect | Input dialog | Required input and options | Success data and presentation |
| --- | --- | --- | --- | --- |
| `files.roots` — discover allowed save destinations | read-only | None | `{}` | `[{root}]` as selectable aliases |
| `files.saveNote` — save Markdown | requires writing | Destination | Prepare `{origin,root,relative_path,markdown_content}` with a safe relative .md path | `Proposal` card with destination and content preview |
| `files.saveAttachment` — save one source attachment | requires writing | Destination | Prepare `{origin:MailOrigin,root,relative_path,source_attachment}` using an available attachment ID and matching permitted extension | `Proposal` card with source filename and destination |
| `github.repos` — discover allowed repositories | read-only | None | `{}` | `[{repo,issuesEnabled:boolean,localCommitEnabled:boolean}]` as repository choices |
| `github.createIssue` — file an issue | requires writing | Destination | Prepare `{origin,repo,title,summary}` with allowlisted owner/repo and configured issue access | `Proposal` card with repository, issue title and body |
| `github.commitStaged` — commit the currently staged index locally | requires writing | Destination | Prepare `{origin,repo,branch,summary}` with mapped local repo and permitted agent/ branch | `Proposal` card with staged paths, index fingerprint, branch and commit message. Execution returns the local commit reference. |

These actions use the existing destination, file type and repository policies. Recheck the staged snapshot after approval. Commit ends at the local branch. The release push script stays a development operation.

## Proposal review and execution

`Proposal` is `{id,version,domain,operation,origin,payload,evidence,citations:[id],risk,conflicts:[id],status,executionRef:string/null,error:string/null}`. Payload is the normalized operation from the originating tool row. Show the selected target, proposed changes and approval state. Status uses the existing values review, edited, approved, executing, executed, dismissed, failed and execution_uncertain.

| Action | Effect | Input dialog | Required input and options | Success data and presentation |
| --- | --- | --- | --- | --- |
| `review.list` — find proposals | read-only | None | `{domain?,status?,account?}` | `[Proposal]` as compact cards |
| `review.detail` — inspect evidence, policy checks and execution | read-only | Choice | `{id}` | `Proposal` with expanded payload, source, conflicts and receipt |
| `review.edit` — revise fields | requires writing | Editor | Confirm `{id,version,changes:object}` with editable payload fields from the originating action. Revalidate merged payload. | `Proposal` with status edited and a new version. Requires fresh approval. |
| `review.dismiss` — dismiss the proposal | requires writing | Choice | Confirm `{id,version}` | `Proposal` with status dismissed |
| `review.approve` — approve and enqueue | requires writing | Choice | Confirm `{id,version}` after showing evidence, conflicts and exact destination | `{proposal:Proposal,queued:boolean}` as receipt. Approval already enqueues execution. |
| `review.enqueueApproved` — resume an approved operation | requires writing | Choice | Confirm `{id,version}`. Backend derives the stored domain and deduplicates existing work. | `{id,status,queued:boolean}` as receipt. Only eligible in approved state. |

Keep the action type and source evidence immutable during edits. Validate state and target version again during execution. When a remote result is uncertain, present that state and direct the owner to inspect the provider. Repeated confirmations must return the original receipt. The five domain-specific approved executors share this review path.

## Connections, Ollama and sync

| Action | Effect | Input dialog | Required input and options | Success data and presentation |
| --- | --- | --- | --- | --- |
| `connections.list` — inspect configured accounts | read-only | None | `{account?}` | `[{account,provider,connected:boolean,reconnectRequired:boolean,permissionsUpdateRequired:boolean}]` as connection cards |
| `connections.authorize` — connect, reconnect or update permissions | requires writing | Choice | Browser `{account}` from the configured allowlist | `{account,provider,state:"awaiting_consent"}` plus a private one-time provider button. Refresh the connection card after the normal OAuth callback. |
| `ollama.models` — show available chat models and readiness | read-only | None | `{}` | `{readiness,available:[name],preferred:string/null,active:string/null}` as model picker with Automatic |
| `ollama.select` — switch model or choose Automatic | requires writing | Choice | Confirm `{model:string/null}`. A name must appear in the installed chat inventory. Null selects Automatic. | `{preferred:string/null,active:string/null,readiness}` after refreshing status |
| `sync.status` — check backend, inference and polling | read-only | None | `{}` | `{backend,polling,intervalSeconds:integer,extractor,activeModel:string/null}` as service status |
| `sync.jobs` — inspect queued, retrying or paused work | read-only | None | `{kind?,account?}` | `[{kind,target,attempts:integer,availableAt:time,lastError:string/null,reconnectRequired:boolean}]` as activity rows. Target may be a mailbox, message or proposal. |
| `sync.now` — request immediate sync | requires writing | None | Confirm `{}` for configured connected accounts | `{queued:true}` as sync acknowledgement |
| `sync.rescan` — rescan recent email text | requires writing | None | Confirm `{}` for the configured lookback and eligible mailboxes. Display scope. | `{queued:true}` as rescan acknowledgement, with readiness failures shown inline |

## Web and document search extensions

| Action | Effect | Input dialog | Required input and options | Success data and presentation |
| --- | --- | --- | --- | --- |
| `search.web` — research public sources | read-only | Scope | `{query,domains?:[hostname],publishedAfter?:date}`. Use a public-safe query. | `EvidenceResult` with numbered links, publishers, dates and coverage |
| `search.documents` — search owner documents | read-only | Scope | `{query,collectionIds?:[id],documentIds?:[id]}`. Default to authorized indexed collections, intersect supplied filters. | `EvidenceResult` with document revision, page or section, excerpt and coverage |

Both actions can contribute evidence to one comparison. Document ingestion is a configured background service. New chat and history navigation are interface controls. The original 62 tool IDs retain their own rows.

## Resolving specific queries

`MailFilter` is an object with optional `from:[address]`, `to:[address]`, `cc:[address]`, `subjectContains`, `bodyPhrase`, `excludePhrases:[string]`, `range`, `read:boolean`, `hasAttachment:boolean`, and `filenameSuffix`. Require at least one predicate or explicit owner selection of the whole mailbox. Match address fields exactly, text and filename suffixes case-insensitively, and phrases literally. AND different fields, OR values within an address list, and exclude a record if any excluded phrase occurs in its subject or indexed body. Both search and count exclude verification messages. Scope and redact source and thread reads by the same rule.

Resolve a query in this order: mailbox and entities, local time bounds, exact predicates, sorting, then selection. “Last week” means the preceding Monday through Sunday in Asia/Kolkata. Weekdays are Mon through Sun. Use stable IDs to break timestamp ties. Cursors bind the filters, scope, ordering and snapshot. Capture `coverage = {asOf:time,scope:[string],complete:boolean,limitations:[string]}`. Apply filters before pagination, counts or picking an ordinal. Missing metadata or an incomplete provider sync makes coverage partial. Report “none in indexed mail” when that is all the evidence supports. Ask about an unsupported predicate if dropping it could change the answer.

| Owner asks | Resolution and result |
| --- | --- |
| “In my college mailbox, find the second newest unread message from Priya last week with ‘quantum’ in the subject and a PDF attached. Ignore newsletters.” | Resolve the mailbox and Priya’s address. Clarify whether “newsletter” means a sender, a literal phrase, or a classification. For a literal exclusion, call `mail.find` with from, range, read=false, subjectContains, filenameSuffix=.pdf and excludePhrases. Sort newest first and take the second matching ID. Show fewer than two matches explicitly. |
| “How many different threads mentioned ‘demo day’ in the body last month?” | Resolve mailbox and previous calendar month. Call `mail.count` with bodyPhrase and unit=threads. Return count and index coverage. |
| “What did we decide in the second thread you just showed?” | Bind “second” to the displayed thread ID. Use the visible evidence for a direct answer if sufficient. Otherwise call `mail.thread` and cite the messages supporting each decision. Flag open questions separately. |
| “Find 45 minutes next week after 2 pm but before 5 pm, Tuesday or Thursday, across both calendars.” | Resolve the two accounts. Call `calendar.freeSlots` with minutes=45, weekdays Tue/Thu and window 14:00–17:00. Return dated choices. Scheduling one requires a subsequent event proposal. |
| “Move only my high-priority Apollo tasks due Friday to Monday at 9.” | Resolve the two dates and mailbox. Use `todo.list` with open, high, exact project and Friday’s half-open day. Display the matching task IDs. Prepare one `todo.update` per selected task and approve each changed due time. |
| “Forward Maya the PDF from that thread, with ‘For review’ as the note.” | Bind thread and sender mailbox, resolve Maya’s exact address, inspect attachment choices, and ask if several PDFs match. Use `mail.forwardDraft` with the selected source and attachment. Offer the reviewed draft’s Send control. |
| “Explain how to request a review, then save a new email to Maya using that wording.” | Give the explanation directly. Resolve the sender mailbox and recipient, preview `mail.compose`, then return the saved draft. |
| “Make that warmer.” | If “that” is wording in Chat, rewrite it directly. If it could mean changing a saved mailbox draft, ask whether to show a rewrite or save an edit. Use `mail.editDraft` only for the latter. |

## Delivery plan

1. **Route and registry.** Add the accessible Chat menu entry, transcript, typed forms, private cards and registry-backed help. Introduce a same-origin chat endpoint on the existing backend. Persist owner conversations and inherited message references locally as specified in the design plan. Keep secret-bearing controls transient. Reuse the local model preference and provide the picker when no model is ready.
2. **Read adapters.** Wrap the existing dashboard APIs for agenda, menu, review, sorter, verification, organization flags, tasks, accounts, models and jobs. Implement scoped detail lookups, mail search, attachment choices, allowlist discovery and immutable sorter snapshots. Apply mailbox filters before limits. Return stable opaque card IDs and redact sensitive fields at the boundary.
3. **Proposal intake.** Existing execution expects an email source. Add a first-class manual origin for owner instructions. `origin` is either `{kind:"owner",account,turnId}` or `MailOrigin = {kind:"mail",account,messageId,evidence}`. The backend binds an owner turn to its actual text and selected mailbox. For mail, verify a verbatim quote against the stored source and derive citations from permitted records. Preserve existing mail proposals and review feedback. Keep reply and attachment operations mail-only. Generalize event ownership checks to include confirmed owner-created assistant events.
4. **Confirmed execution.** Wrap existing decision, queue and OAuth services. Persist idempotency keys and receipts for writes, bind preview tokens to session, normalized arguments, snapshot/version and expiry (ten minutes), and revalidate in the single backend process. Drive completion from durable proposal status and execution references. Jobs without a durable completion receipt show acceptance plus current activity. Keep the existing loopback, same-origin and OAuth callback boundaries.
5. **New capabilities.** Extend the mail index with normalized recipients, attachment metadata and read state. Add provider-backed draft tracking, version checks, send receipts, archive and read-state adapters. Extend task proposal schemas and executors for update and reopen. Implement calendar availability from normalized busy/transparent occurrences and expose coverage gaps. Gate new actions individually in the picker and router until their dependencies are ready.
6. **Acceptance.** Require a registry test for each table row covering schema validation, result shape and permitted state transition. Exercise an ambiguous event, “create a task” with no source email, saved edit followed by approval, duplicate approval after reload, stale bulk Trash with new arrivals, expired OTP at midnight, failed clipboard access, paused Google grant, no installed chat model, changed Git index and uncertain provider draft. Assert zero tool invocations for general answers, pasted-text rewrites and unresolved routing ambiguities. Test exact predicate intersections across pages, partial coverage, duplicate recipient names, changed draft versions, missing send consent and an uncertain send receipt. Verify keyboard access to every confirmation and private control.

Existing contracts and implementation anchors: [backend API](../backend/specs/api.md), [sync and review](../backend/specs/sync-and-review.md), [operation schemas](../backend/src/agent-types.ts), [proposal policy](../backend/src/policy.ts), [proposal lifecycle](../backend/src/proposals.ts), [dashboard views](../frontend/specs/dashboard.md).
