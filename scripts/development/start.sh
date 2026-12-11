#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."

if [[ ! -x backend/node_modules/.bin/tsx || ! -x frontend/node_modules/.bin/vite ]]; then
  printf 'Run scripts/development/setup.sh before starting the development servers.\n' >&2
  exit 1
fi

# Read the backend port with the same environment precedence as the backend.
backend_port=$(cd backend && node --require dotenv/config -p 'Number(process.env.PORT ?? 3000)')

# Give each server its own process group so cleanup reaches npm and watch subprocesses.
set -m
backend_pid=
frontend_pid=
cleanup() {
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

HOST=127.0.0.1 npm --prefix backend run dev </dev/null &
backend_pid=$!
BACKEND_ORIGIN="http://127.0.0.1:$backend_port" npm --prefix frontend run dev </dev/null &
frontend_pid=$!
wait -n "$backend_pid" "$frontend_pid"
