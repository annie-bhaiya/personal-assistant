# Personal Assistant backend

This service uses Node.js 24, TypeScript, Express, and SQLite. It owns OAuth, polls mailbox and calendar APIs, and schedules review and publishing jobs. The frontend is a [separate package](../frontend/README.md).

## Native setup

Run these commands from this directory.

```sh
npm ci
npm run setup
npm run dev
```

Setup creates `.env` when needed, fills in missing local keys, and preserves existing credentials and encryption keys. For normal use, `npm start` builds the current source when the compiler is installed and starts the backend. Check [health](http://127.0.0.1:3000/health). To use the dashboard, also start the frontend or follow [container setup](../README.md).

| Setting | Purpose |
| --- | --- |
| `HOST`, `PORT` | Native bind address and port, default `127.0.0.1:3000` |
| `PUBLIC_BASE_URL` | OAuth callback origin, default `http://localhost:3000` |
| `DATABASE_PATH` | SQLite path, native default `./data/assistant.sqlite` |
| `POLL_INTERVAL_SECONDS` | Provider polling frequency, default 60 seconds and minimum 30 |
| `INITIAL_SYNC_DAYS` | Recent history backfill, default 30 days |
| `GOOGLE_ACCOUNTS`, `MICROSOFT_ACCOUNTS` | Comma-separated mailbox allowlists |
| `GOOGLE_TARGET_ACCOUNT` | Google mailbox that owns the separate publishing calendar. An empty setting disables publishing. |
| `TOKEN_ENCRYPTION_KEY` | Key used to encrypt persisted OAuth tokens |
| `OLLAMA_SERVICE_KEY` | Shared key used by the backend and extractor |

Copy `config/personal-context.example.json` to the ignored `config/personal-context.local.json` to supply optional owner and mailbox context. Keep `.env`, local configuration, and the database private. Back up `.env` and `data/` together while the backend is stopped.

## Connect accounts and enable extraction

See [OAuth setup](docs/oauth.md) for Google and Microsoft registration and consent. Connect the Google publishing account first if you configured one. Use Connections in the dashboard. With the API running, the CLI can also connect an account or list events.

```sh
npm run connect -- address@example.com
npm run events
```

For native model extraction, start local Ollama, pull `qwen3:4b-instruct`, and run `npm run assistant` in a separate terminal from this directory. That service defaults to `127.0.0.1:3001` and calls Ollama at `127.0.0.1:11434`. See [operations](docs/operations.md) and [model configuration](docs/agent-pipeline.md) for details.

## Check changes

Install Git so the backend suite can create a temporary repository for its Git workflow checks.

```sh
npm run build
npm test
```

Tests use temporary state and mocked providers. Check live consent, model readiness, and publishing separately when changing those flows.

See [architecture](docs/architecture.md), [operations](docs/operations.md), [API contract](specs/api.md), and [sync and review](specs/sync-and-review.md).
