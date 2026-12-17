#!/usr/bin/env bash
set -euo pipefail

dashboard_url=${1:-http://localhost:3000/dashboard/}
origin=${dashboard_url%/}
origin=${origin%/dashboard}
if (( $# > 1 )) || [[ ! $origin =~ ^http://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?$ ]]; then
  printf 'Usage: %s [loopback dashboard URL]\n' "${0##*/}" >&2
  exit 2
fi

request=(curl --noproxy '*' --silent --show-error --max-time 10)

dashboard=$("${request[@]}" --fail --location --write-out $'\n%{url_effective}' "$dashboard_url")
if [[ $dashboard != *'<title>Personal Assistant</title>'* || ${dashboard##*$'\n'} != "$origin/"* ]]; then
  printf 'Dashboard did not serve the expected HTML at %s.\n' "$dashboard_url" >&2
  exit 1
fi

health=$("${request[@]}" --fail "$origin/health")
if [[ ! $health =~ \"status\"[[:space:]]*:[[:space:]]*\"ok\" ]]; then
  printf 'Backend health check failed through %s.\n' "$origin" >&2
  exit 1
fi

menu=$("${request[@]}" --fail -H "Origin: ${origin%:80}" -H 'Sec-Fetch-Site: same-origin' "$origin/api/menu")
if [[ ! $menu =~ \"weekStarts\"[[:space:]]*:[[:space:]]*\"Monday\" ]]; then
  printf 'Menu API returned an unexpected response through %s.\n' "$origin" >&2
  exit 1
fi

for provider in google microsoft; do
  callback=$("${request[@]}" --write-out $'\n%{http_code}' "$origin/oauth/$provider/callback")
  if [[ $callback != 'Invalid or expired OAuth callback.'*$'\n400' ]]; then
    printf 'The %s OAuth callback did not reach the backend through %s.\n' "$provider" "$origin" >&2
    exit 1
  fi
done

printf 'Dashboard, health, menu API, and OAuth callback routes passed through %s.\n' "$origin"
