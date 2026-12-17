# Local backend API

The dashboard makes same-origin requests. The API also accepts direct loopback clients for native development. The [container gateway](../../docs/containers.md) exposes these routes on its host loopback port. JSON write requests use `Content-Type: application/json`.

| Method | Route | Contract |
| --- | --- | --- |
| GET | `/health` | Liveness, polling mode, and the configured polling interval in seconds. |
| GET | `/api/status` | Polling interval, extractor readiness, available local chat models, active model, and saved model preference. |
| PUT | `/api/ollama/model` | Save an installed chat model with `{"model":"name:tag"}` or select Automatic with `{"model":null}`. |
| GET | `/api/accounts` | Configured mailbox allowlist, provider, and connection state. `reconnectRequired` indicates a rejected Google refresh token. `gmailPermissionsUpdateRequired` indicates a connected Google mailbox whose saved grant lacks the configured Gmail scope. |
| POST | `/api/accounts/:email/connect` | Create a one-time OAuth URL for an allowlisted mailbox. State expires after ten minutes. |
| GET | `/oauth/:provider/callback` | Complete Google or Microsoft browser consent with valid state and code. |
| GET | `/api/menu` | Weekly meal menu, meal times, and timezone. |
| GET | `/api/events?from=…&to=…` | Return events and meals that overlap an increasing range up to 93 days. Use actual ISO 8601 timestamps with offsets. URL-encode query parameter values. |
| GET | `/api/review` | Calendar and invitation candidates awaiting review. |
| GET | `/api/mail-sorter` | Mail awaiting a sorting decision, including subject, sender, account, and an excerpt. |
| POST | `/api/mail-sorter` | Submit `{"ids":["message-id"]}` to queue Trash for the specified messages still awaiting a decision. Returns the count as `queued`. |
| POST | `/api/mail-sorter/:id` | Submit `{"decision":"keep"}` or `{"decision":"trash"}`. Trash queues a provider move. A decision that has already been applied returns HTTP 409. |
| PATCH | `/api/events/:id` | Set `status` to `confirmed` or `dismissed` for an invitation or email event. Recurring invitations remain in review until dismissed. |
| GET | `/api/proposals` | List review proposals, with optional `domain` and `status` filters. |
| PATCH | `/api/proposals/:id` | Apply `decision` of `approve`, `dismiss`, or `edit`. Supply a `payload` for edits. |
| POST | `/api/proposals/:id/execute` | Enqueue execution of an approved proposal. Supply the proposal's `domain`. |
| GET | `/api/todos` | Return local tasks. |
| GET | `/api/organization-mail` | Summarize organization verification and account actions. |
| GET | `/api/verification` | Return only today's verification notices in Asia/Kolkata with an available code or HTTPS confirmation link. The response uses `Cache-Control: no-store`. |
| GET | `/api/jobs` | List outstanding jobs, attempts, and retry errors. `reconnectRequired` identifies jobs paused pending Google mailbox consent. |
| POST | `/api/sync` | Queue an immediate sync and return HTTP 202. |
| POST | `/api/rescan-text` | Queue a recent-mail rescan and return HTTP 202 when extraction is configured. |

A queued response means the worker accepted the request. Use `/api/jobs` or the Connections view for progress. See [sync and review](sync-and-review.md) for rescan, approval, and publication behavior.

## Chat

The dashboard sends a per-tab random UUID in `X-Chat-Session`. The existing host, origin, no-store and JSON rules apply. The header binds previews to the initiating tab. It is not network authentication. Keep the dashboard on loopback.

| Method | Route | Contract |
| --- | --- | --- |
| GET | `/api/chat` | Return the tool registry, accounts, conversation list, boundary and latest 60 original messages. Supply `conversation` to resume, `boundary` to hold the inherited timeline of an unsaved chat and `before` for older sequence numbers. |
| POST | `/api/chat` | Submit `{text?,action?,args?,turn?,conversation?,boundary?}`. Provide text or a registered action. The optional client turn UUID deduplicates submissions. Omitting conversation starts one. Returns conversation, turn and an answer, clarification, error or ordered tool results. |
| POST | `/api/chat/resolve` | Supply `{turn,conversation,args}` to fill missing fields. Writes still need confirmation. |
| POST | `/api/chat/confirm` | Supply only `{turn,conversation,token}`. The server rechecks the saved arguments, permission and target. A replay returns the recorded receipt. Refresh stale or expired previews. |
| POST | `/api/chat/cancel` | Supply `{turn,conversation}` to discard undispatched work. |
| GET | `/api/chat/source/:id` | Fetch a document passage by opaque citation ID after checking live authorization and revision. |
| GET | `/api/activity` | Recent stage outcomes and attempts, aggregate local inference timings and document indexing states. |

A single natural-language menu or calendar lookup can return `text` alongside its structured result. The server builds this reply from the validated tool output. Relative dates use Asia/Kolkata. Without a date, a meal lookup uses today and a named event lookup searches the next 90 days including today. Past-tense questions search the prior 30 days through today. The optional `calendar.find` field `query` ranks whole words in titles after applying the ordinary scope and filters. It tolerates variations in spacing and punctuation. Ties are shown together. The `titleContains` filter keeps its literal substring behavior.

[Action contracts](../../specs/chat.md) describe the fields. In form submissions use the top-level account and, for mail-backed actions, messageId and evidence. The server supplies origin and versions. An empty mail filter requires explicit `wholeMailbox: true`. The Chat verification tools return only notice metadata. Reveal, copy and open fetch today's private values transiently from `/api/verification`. OAuth uses the existing connect endpoint and callback. Never treat a queued result as completed work.
