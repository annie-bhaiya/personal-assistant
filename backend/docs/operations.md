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
