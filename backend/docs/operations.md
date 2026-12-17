# Backend operations

Use the [backend README](../README.md) for native startup and [container operations](../../docs/containers.md) when using Compose. Run the npm commands below from `backend/`.

## Native extraction

The development launcher starts Ollama and runs the extractor in watch mode. It reuses a running extractor that supports model discovery. Install the models once using the pull commands below. For manual operation, follow these steps.

1. Start local Ollama. If a desktop app already runs its server, use that running instance. Otherwise run `ollama serve`.
2. Pull the models and start the extraction service from this directory.

   ```sh
   ollama pull qwen3:4b-instruct
   ollama pull nomic-embed-text
   npm run assistant
   ```

3. Run the backend in a second terminal with `npm run dev`. Restart both Node processes after changes to their environment.

The extractor listens on `127.0.0.1:3001` by default and calls Ollama at `127.0.0.1:11434`. Its `/ready` endpoint returns HTTP 200 when a local chat model is available and HTTP 503 otherwise. Use Connections to see the active model and switch among installed chat models. See [email agent and local retrieval](agent-pipeline.md) for model selection and embeddings.

## Local clients

```sh
npm run events
npm run events -- "2026-12-01T00:00:00+05:30" "2026-12-08T00:00:00+05:30"
npm run rescan-text
```

The events command uses a seven-day range by default. The text rescan queues recent mail for extraction once the configured model is ready and preserves confirmed and dismissed events. Reach the API with a separate client while the service runs.

```sh
curl http://127.0.0.1:3000/api/accounts
curl http://127.0.0.1:3000/api/review
curl http://127.0.0.1:3000/api/jobs
curl -X POST http://127.0.0.1:3000/api/sync
```

Use [the API contract](../specs/api.md) for request formats. Check the Connections view or `/api/jobs` after queuing sync or publishing.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| CLI cannot reach the API | Start the backend or Compose gateway and check `/health`. Verify `HOST`, `PORT`, and `PUBLIC_BASE_URL` for native development. |
| OAuth redirect mismatch | Verify the registered Web callback URL against `PUBLIC_BASE_URL`. See [OAuth setup](oauth.md). |
| Token exchange fails | Check the app registration's client secret and expiration. For Microsoft, copy the secret's Value. |
| Mailbox disconnected | Start a new Connections consent flow for the mailbox. Verify the resulting account state. |
| Google sync paused for reconnect | In Connections, select **Reconnect**, choose that mailbox, and complete consent. Paused jobs resume with their saved polling cursors. If access expires repeatedly, check the Google Auth Platform publishing status. |
| Extraction job retries | Check `/api/status`, Ollama model installation, and the shared service key. For native runs, also check `http://127.0.0.1:3001/ready`. |
| Calendar output is absent | Verify that `GOOGLE_TARGET_ACCOUNT` is configured and connected, then check `/api/jobs`. |
| Database fails to open | Verify permissions on the data directory, keep SQLite on a local disk, and run a single backend process against it. |

Run `npm run build` and `npm test` for local checks. When verifying live behavior, check connected accounts and extractor readiness, then observe an invitation update or a reviewed calendar suggestion through publication into the separate Assistant calendar. Check pending and retrying jobs before judging whether a queued action finished.

## Chat and mail analysis

Stop the existing backend before upgrading. Back up the local database and its token encryption configuration together while stopped. On startup the schema upgrade retains existing mail proposals and feedback, adds owner turns, and creates the Chat, run and evidence tables. Run just one backend per SQLite file. Restart the extractor as well so it exposes the authenticated local `/chat` inference endpoint. The dashboard uses `#chat`.

- The structured tool picker works without a model. Select the local generation model in Connections. Keep the same `OLLAMA_EMBED_MODEL` on backend and extractor. Embedding outages fall back to lexical search. Backfill uses a separate low-priority lane.
- Set `CHAT_DOCUMENT_ROOTS` to a JSON map such as `{"handbooks":"/srv/assistant/handbooks"}` to enable local reading. Use dedicated, nonsecret folders accessible to the backend. In a container use a read-only mount and the container path. Markdown, text and text PDFs up to 8 MiB and 300 PDF pages are supported. Indexing runs on the polling schedule. Replacing or removing a file invalidates its earlier citations. File writes still use the independent ALLOWED_FILE_ROOTS map.
- Set `BRAVE_SEARCH_KEY` only on the backend for public research. Select Web and enter public wording. The backend sends that query to Brave Search and inspects up to five public HTTPS pages. Public page cache entries may be reused for one hour. Leave the key blank to disable web lookup.
- `AGENT_REPLY_DRAFTS=1` enables mailbox drafts and encrypted storage of eligible incoming attachments for forwarding. Microsoft send additionally needs `CHAT_MICROSOFT_SEND=1`, delegated Mail.Send permission on the registration, and a fresh connection that grants it. Only tracked drafts appear. Inspect rich-text drafts and unsupported attachment edits in the provider. Never resubmit an uncertain write until its outcome has been checked there.
- `CHAT_DISABLED_ACTIONS` and `MAIL_DISABLED_DOMAINS` take comma-separated IDs. Change `MAIL_PIPELINE_VERSION` to distinguish future analysis runs. A text rescan starts a new generation and keeps review decisions. An exhausted specialist stops after three attempts. Check Connections for activity and restore the failing dependency before requesting a rescan.
- Use `npm run build` and `npm test`. The suite includes a restart replay and a synthetic retrieval regression check. Run `node_modules/.bin/tsx --test tests/retrieval.test.ts` for separate latency and ranking diagnostics. These fixtures use deterministic vectors and exact identifiers. They do not measure production model quality. No cross-encoder is enabled.
