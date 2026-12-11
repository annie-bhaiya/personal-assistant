# Personal Assistant

Personal Assistant is a local calendar and email review dashboard. It brings together events from Google Calendar, invitations from Gmail and Outlook, and the weekly mess menu. Local Ollama can suggest actions for you to review.

| Directory | Contents |
| --- | --- |
| [frontend](frontend/README.md) | Vite dashboard and frontend container |
| [backend](backend/README.md) | Node.js API, OAuth, SQLite, polling, and extraction service |
| [docs](docs/architecture.md) | Project architecture and container operations |
| [scripts](scripts) | Shell commands for development, testing, and production |
| [specs](specs/product.md) | Product behavior and links to service specifications |

## Run with Docker Compose

Run these commands from the repository root in Bash on Linux or WSL with Node.js 24 or later and Docker Compose.

```sh
scripts/development/setup.sh
scripts/production/compose.sh start
```

Open [the dashboard](http://localhost:3000/dashboard/). The dashboard and meal schedule are available before connecting accounts. Fill in `backend/.env` using the [OAuth setup guide](backend/docs/oauth.md) to enable mailbox and calendar sync. Recreate the containers after editing configuration.

`compose.sh start` builds the images and waits for the stack to become healthy. Use `compose.sh build` to package the production images. The `status`, `logs`, `stop`, and `config` commands show service state, follow output, stop the stack, and validate its configuration. See [container operations](docs/containers.md) for model setup and persisted data.

## Develop without containers

Stop the Compose stack before starting native development against the same port or database. Run setup on the first checkout or when dependencies change.

```sh
scripts/development/setup.sh
scripts/development/start.sh
```

Open [the development dashboard](http://127.0.0.1:5173/). The launcher starts or reuses local Ollama and the extractor before starting both watch servers. Install the Ollama CLI in Linux or WSL for automatic startup. Ctrl+C stops processes started by this launcher. Vite proxies to the native backend port configured by `PORT`, which defaults to 3000. See [backend operations](backend/docs/operations.md) for model downloads.

## Run checks

```sh
scripts/testing/check.sh
scripts/production/compose.sh config
```

`check.sh` runs the test suites and builds both packages. Run `scripts/testing/test.sh` for package tests or `scripts/development/build.sh` to generate both local builds.

With a stack running, the smoke script uses `curl` to check the dashboard, health endpoint, menu API, and OAuth callback routing through the frontend origin.

```sh
scripts/testing/smoke.sh                          # Compose at the default port
scripts/testing/smoke.sh http://127.0.0.1:5173/   # Native development
```

## Push changes to Git

Stage and commit the changes you want to publish, then run `scripts/production/push.sh`. It requires a clean worktree, runs the tests and builds, and pushes the current branch to its configured upstream. For a new branch, it sets up the matching branch on `origin`. Git rejects non-fast-forward updates, so integrate any remote changes before retrying.
