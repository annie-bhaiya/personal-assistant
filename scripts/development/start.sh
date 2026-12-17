#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."

if [[ ! -x backend/node_modules/.bin/tsx || ! -x frontend/node_modules/.bin/vite ]]; then
  printf 'Run scripts/development/setup.sh before starting the development servers.\n' >&2
  exit 1
fi

# Read the backend port with the same environment precedence as the backend.
settings=$(cd backend && node --require dotenv/config -e '
  function localOrigin(value) {
    const url = new URL(value);
    if (url.protocol !== "http:" || !["localhost","127.0.0.1","[::1]"].includes(url.hostname) || url.href !== url.origin + "/")
      throw new Error("Development services require loopback HTTP origins");
    return url;
  }
  const extractor = localOrigin(process.env.OLLAMA_SERVICE_URL || "http://127.0.0.1:" + (process.env.OLLAMA_SERVICE_PORT || 3001));
  console.log(Number(process.env.PORT ?? 3000), localOrigin(process.env.OLLAMA_URL || "http://127.0.0.1:11434").origin,
    extractor.origin, extractor.hostname === "[::1]" ? "::1" : "127.0.0.1", extractor.port || "80");')
read -r backend_port ollama_url extractor_url extractor_host extractor_port <<< "$settings"

# Give each server its own process group so cleanup reaches npm and watch subprocesses.
set -m
backend_pid=
frontend_pid=
owned=()
cleanup() {
  for pid in "${owned[@]}"; do kill -TERM -- "-$pid" 2>/dev/null || true; done
  if [[ -n "$frontend_pid" ]]; then
    kill -TERM -- "-$frontend_pid" 2>/dev/null || true
  fi
  if [[ -n "$backend_pid" ]]; then
    kill -TERM -- "-$backend_pid" 2>/dev/null || true
  fi
  wait || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

ready() { curl --noproxy '*' -fsS --max-time 2 "$1" >/dev/null 2>&1; }
await_service() {
  for ((attempt=0; attempt<60; attempt++)); do
    if ready "$1"; then return; fi
    kill -0 "$2" 2>/dev/null || break
    sleep 0.5
  done
  printf 'Service failed to start at %s\n' "$1" >&2
  return 1
}
if ! ready "$ollama_url/api/tags"; then
  command -v ollama >/dev/null || { echo 'Install Ollama in Linux/WSL to run the development stack.' >&2; exit 1; }
  OLLAMA_HOST="$ollama_url" OLLAMA_NO_CLOUD=1 ollama serve </dev/null &
  owned+=("$!")
  await_service "$ollama_url/api/tags" "$!"
fi
if extractor_health=$(curl --noproxy '*' -fsS --max-time 2 "$extractor_url/health" 2>/dev/null); then
  if ! node -e 'try { if (JSON.parse(process.argv[1]).modelCatalog === true) process.exit(0); } catch {} process.exit(1);' "$extractor_health"; then
    printf 'The extractor at %s predates Ollama model selection. Stop it and start the development stack again.\n' "$extractor_url" >&2
    exit 1
  fi
else
  OLLAMA_SERVICE_HOST="$extractor_host" OLLAMA_SERVICE_PORT="$extractor_port" npm --prefix backend run assistant:dev </dev/null &
  owned+=("$!")
  await_service "$extractor_url/health" "$!"
fi

HOST=127.0.0.1 npm --prefix backend run dev </dev/null &
backend_pid=$!
BACKEND_ORIGIN="http://127.0.0.1:$backend_port" npm --prefix frontend run dev -- --port "${FRONTEND_PORT:-5173}" </dev/null &
frontend_pid=$!
wait -n "$backend_pid" "$frontend_pid" "${owned[@]}"
