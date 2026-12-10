# Personal Assistant

Personal Assistant is a local calendar and email review dashboard. It brings together events from Google Calendar, invitations from Gmail and Outlook, and the weekly mess menu. Local Ollama can suggest actions for you to review.

| Directory | Contents |
| --- | --- |
| [frontend](frontend/README.md) | Vite dashboard and frontend container |
| [backend](backend/README.md) | Node.js API, OAuth, SQLite, polling, and extraction service |
| [docs](docs/architecture.md) | Project architecture and container operations |
| [specs](specs/product.md) | Product behavior and links to service specifications |

## Run with Docker Compose

Install Node.js 24 or later and Docker Compose, then run these commands from the repository root.

```sh
npm --prefix backend ci
npm --prefix backend run setup
docker compose --env-file backend/.env up --build -d
```

Open [the dashboard](http://localhost:3000/dashboard/). The dashboard and meal schedule are available before connecting accounts. Fill in `backend/.env` using the [OAuth setup guide](backend/docs/oauth.md) to enable mailbox and calendar sync. Recreate the containers after editing configuration.

See [container operations](docs/containers.md) for model setup, logs, and persisted data.

## Develop without containers

Use two terminals, from the repository root in each. Stop the Compose stack first if it is using the same port or database.

```sh
npm --prefix backend ci
npm --prefix backend run setup
npm --prefix backend run dev
```

```sh
npm --prefix frontend ci
npm --prefix frontend run dev
```

Open [the development dashboard](http://127.0.0.1:5173/). The backend listens on `127.0.0.1:3000` by default. See [backend setup](backend/README.md) for native Ollama.

## Run checks

```sh
npm --prefix frontend test
npm --prefix frontend run build
npm --prefix backend test
npm --prefix backend run build
docker compose --env-file backend/.env config --quiet
```
