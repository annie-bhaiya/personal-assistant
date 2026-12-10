# Repository instructions

Personal Assistant is a private, local dashboard and synchronization backend. Read the [product specification](specs/product.md) and [architecture](docs/architecture.md) for cross-service changes. Follow the additional instructions in [frontend/AGENTS.md](frontend/AGENTS.md) and [backend/AGENTS.md](backend/AGENTS.md) when working in those directories.

- Keep dashboard dependencies and assets in `frontend/` and API, provider, storage, and extraction code in `backend/`. Keep shared deployment configuration at the repository root.
- Keep listeners reachable from the owner’s machine over loopback. Preserve same-origin dashboard access and the provider OAuth callback paths.
- Preserve local `backend/.env`, `backend/data/`, and `backend/tokens/`. Use placeholders for credentials in tracked samples. Keep real messages, tokens, databases, and logs out of Git and container build contexts.
- Keep one backend process per SQLite database. Preserve polling cursors, idempotent publishing, and review decisions.
- Run the documented build and test commands for affected packages. Validate the Compose configuration and same-origin routes when changing deployment.
