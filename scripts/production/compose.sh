#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."

usage() {
  printf 'Usage: %s {build|start|stop|status|logs [service...]|config}\n' "${0##*/}" >&2
  exit 2
}

action=${1:-}
case "$action" in
  build|start|stop|status|config) (( $# == 1 )) || usage ;;
  logs) shift ;;
  *) usage ;;
esac

env_file=${PA_ENV_FILE:-./backend/.env}
if [[ ! -r $env_file ]]; then
  printf 'Cannot read %s. Run scripts/development/setup.sh or set PA_ENV_FILE.\n' "$env_file" >&2
  exit 1
fi
compose=(docker compose --env-file "$env_file")

case "$action" in
  build) exec "${compose[@]}" build ;;
  start) exec "${compose[@]}" up --build --wait ;;
  stop) exec "${compose[@]}" down ;;
  status) exec "${compose[@]}" ps ;;
  logs) exec "${compose[@]}" logs --follow "$@" ;;
  config) exec "${compose[@]}" config --quiet ;;
esac
