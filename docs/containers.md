# Container operations

Follow the [Compose quick start](../README.md#run-with-docker-compose), then run these commands from the repository root. Docker Engine and Docker Desktop both work with the Docker Compose plugin.

Compose runs `frontend`, `backend`, `extractor`, and `ollama`. The frontend serves the built dashboard and proxies the API and OAuth callbacks. It is the only service with a host port. Open [the dashboard](http://localhost:3000/dashboard/) or check [the health endpoint](http://localhost:3000/health).

To use another host port, set `PA_PORT` in `backend/.env`. Compose derives its callback origin from that setting. Update both provider registrations and set `PUBLIC_BASE_URL` to that origin if you run the native CLI against the Compose stack. `PORT` controls the native backend listener. Stop one stack before starting another against the same database or host port.

## Models

Use Ollama inside the running stack to download the default calendar, router, and embedding models.

```sh
docker compose --env-file backend/.env exec ollama ollama pull qwen3:4b-instruct
docker compose --env-file backend/.env exec ollama ollama pull nomic-embed-text
```

If you override model settings, pull the configured models instead. See [email agent and local retrieval](../backend/docs/agent-pipeline.md) for optional specialists. Check model readiness in Connections or at [the status endpoint](http://localhost:3000/api/status).

## State and local configuration

- `backend/.env` holds OAuth registration values, token encryption configuration, and mailbox settings. Preserve it together with the database so stored tokens can still be decrypted.
- To use a different application environment file, set `PA_ENV_FILE` to that path and pass the same path to Compose with `--env-file`.
- Compose mounts `backend/data/` at `/data` and uses `/data/assistant.sqlite`. Set `PA_DATA_DIR` to use a different directory containing `assistant.sqlite`. On Linux, set `PA_UID` and `PA_GID` to the owner of the mounted data directory if the backend cannot write to it.
- Compose mounts `backend/config/` read-only for optional local context. Ollama stores downloaded models in a named volume.
- File and local Git destinations must exist inside the backend container. If you enable those features, use a local Compose override to bind mount the specific directories and map their container paths in `.env`. Keep credentials and private context out of the build context and Git.
- Stop the stack before backing up the data directory and environment file. Use one backend per database. Keep the database on a local disk.

## Operate the stack

```sh
docker compose --env-file backend/.env ps
docker compose --env-file backend/.env logs -f frontend backend extractor
docker compose --env-file backend/.env up -d
docker compose --env-file backend/.env down
```

After editing `backend/.env`, rerun `up -d` to apply the changes. Add `--build` when deploying source or Dockerfile changes. `down` leaves the bind-mounted database and named model volume in place.
