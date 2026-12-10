# Email agent and local retrieval

The backend owns the SQLite database. A separate extractor owns model requests to local Ollama. Native development uses loopback ports 3000 for the backend and 3001 for the extractor. The calendar and invitation paths use the existing deterministic sync. OAuth tokens, cursors, events, and exports stay in their original tables. New mail and review state use additive tables in the same database.

## Mail to proposal

1. The backend reads MIME messages in memory and records same-mailbox thread links from Message-ID, In-Reply-To, and References. It separates current text from quoted history. Invitation attachments go through the existing ICS parser. Plain-text attachment excerpts are available to specialists.
2. The router reads the active mailbox profile and returns typed domains, urgency, suspected injection, and up to three search queries. Each router and specialist call puts email and retrieved text inside a randomized boundary. The model receives no execution tools.
3. SQLite searches account-scoped FTS5 and sqlite-vec indexes. Results use reciprocal rank fusion and temporal decay. The backend includes recent same-thread text, matching entities, calendar availability or open tasks, allowlisted folder or Git manifests where applicable, and recent same-domain approval and dismissal examples. Retrieval continues with FTS5 if the embedding model is unavailable. Embeddings use 768 dimensions.
4. Specialists propose calendar events, tasks, file saves, GitHub actions, or replies. The policy validates exact evidence, known citations, timestamps, event ownership, and destination restrictions. Suspected injection raises the risk level. Every proposal waits for human review.
5. Review can approve, edit, or dismiss. Saving an edit leaves approval pending. Approval enqueues an action. The action worker checks policy again and records the result. Calendar actions reuse the idempotent publisher. A remote issue or draft with an unknown outcome is recorded for inspection before another attempt.

The [prompt source](../src/agent-prompts.ts) contains the router and all five specialist instructions. Typed inputs and outputs are in [agent-types.ts](../src/agent-types.ts). Mail subjects, bodies, attachment excerpts, and decisions are stored on the local machine. Allowlisted attachment bytes are encrypted using the existing token encryption key.

## Models and capabilities

The normal setup uses `nomic-embed-text` for embeddings and `qwen3:4b-instruct` for the router, calendar, and tasks. Install `qwen2.5-coder:7b` for file and GitHub proposals and `qwen2.5:7b` for reply proposals. The installed `OLLAMA_MODEL` temporarily handles optional specialists when a configured specialist model is missing. Run Ollama with cloud capabilities disabled for local processing.

Calendar and tasks are available after setup. To enable the optional destinations, set the following in the local `.env` and restart the backend.

| Setting | Value |
| --- | --- |
| `ALLOWED_FILE_ROOTS` | JSON object mapping folder aliases to existing absolute local directories, for example `{"notes":"/home/user/approved-notes"}`. Existing files are never overwritten. |
| `ALLOWED_GITHUB_REPOS` | Comma-delimited `owner/repo` names. |
| `GITHUB_LOCAL_REPOS` | JSON object mapping the same GitHub names to local checkout roots. To approve a commit, stage the intended changes in the local index first. The executor records a commit on the proposed `agent/*` branch. |
| `AGENT_GITHUB_TOKEN` | Local credential with issue write access on allowlisted repositories. |
| `AGENT_REPLY_DRAFTS` | Set to `1` and reconnect only mailboxes where you want provider drafts. Google requests Gmail compose access. Microsoft requests `Mail.ReadWrite`. The executor creates drafts. |

## User and MCP interfaces

Reply proposals require a named individual in the From header and a genuine personal request to connect or follow up. Automated notices, shared mailboxes, promotions, and ambiguous sender identities are excluded. Provider drafts still require approval.

The dashboard's **Review** view and `GET /api/organization-mail` show organization verification notices and account actions. Verification flags retain only the organization and date. Account action counts group explicit account identifiers by sender organization and count each mailbox delivery once per account. Notices without a clear identifier are shown separately. These views fill as mail is processed.

In the dashboard, open **Review** to inspect proposals, evidence, and any conflicts. It also shows the local task list. The loopback API offers `GET /api/proposals`, `PATCH /api/proposals/:id`, and `GET /api/todos`. A proposal PATCH accepts `approve`, `edit` with a `payload` object, or `dismiss` in the `decision` field. Existing calendar read and review endpoints work alongside the unified queue.

Connect an MCP client over stdio with `node scripts/mcp-agent.mjs`, using `backend/` as the working directory. The MCP bridge calls the loopback API directly. The tools list proposals and enqueue execution for already approved IDs in each domain. A client overlay can use the same local execution interface.

Mail indexed by the upgrade accumulates as polling runs. The existing recent-mail rescan can index older mail. It rebuilds pending email suggestions, so review outstanding items before invoking it when those candidates matter.
