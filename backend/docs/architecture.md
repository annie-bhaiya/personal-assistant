# Backend architecture

```text
Gmail + Google Calendar APIs ─┐
                              ├─ Backend API and scheduler ─ SQLite
Microsoft Graph mail API ──────┘           │
                                           ├─ Google Calendar API (separate calendar)
                                           └─ Extractor ─ Ollama
```

`src/index.ts` and `src/server.ts` start the backend. `src/sync.ts` schedules work on startup and every `POLL_INTERVAL_SECONDS`, which defaults to 60 seconds. The worker checks SQLite each second and runs up to one mail job and one calendar job concurrently. This lets calendar reads and publishing continue during mail extraction. Job retries use exponential backoff up to one hour. Run one backend instance per database.

| Source | Responsibility |
| --- | --- |
| `src/config.ts` | Environment and mailbox configuration |
| `src/providers.ts` | OAuth, identity checks, token refresh, and provider API calls |
| `src/store.ts` | SQLite schema, token encryption, jobs, and event persistence |
| `src/sync.ts` | Provider cursors, calendar snapshots, mail ingestion, scheduling, and publishing |
| `src/extract.ts` | ICS parsing, invitation identity, cancellations, and timezone handling |
| `src/ollama-service.ts` | Separate extraction service, model requests, and structured output validation |
| `src/meals.ts` | Weekly menu and timezone-aware meal windows |
| `scripts/` | Setup and local API clients, including the MCP bridge |

## State and processing

Gmail uses stored history IDs after an initial backfill. Microsoft Graph discovers nested folders and stores delta links per folder. The backend parses MIME in memory and uses processed-message IDs to avoid repeated work during normal polling. The email agent stores local retrieval context and proposals in SQLite. See [email agent and local retrieval](agent-pipeline.md) for that path.

The calendar reader refreshes each connected Google account's primary calendar snapshot. The publisher uses deterministic event IDs and records export fingerprints for idempotent writes and deletes. Invitation records remain separate from the primary snapshot. A rescan waits for the configured extractor to report readiness before resetting recent mail processing in a transaction. Confirmed and dismissed events are preserved.

## Local interfaces

The API accepts same-origin requests through the dashboard proxy and from permitted loopback clients. OAuth defaults to `http://localhost:3000` and uses single-use, time-limited state. SQLite keeps OAuth tokens encrypted with the key supplied in `.env`. The extraction service requires the shared service key and calls local Ollama. See the [API contract](../specs/api.md) and [deployment architecture](../../docs/architecture.md).
