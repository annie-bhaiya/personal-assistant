#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."

node -e 'if (Number(process.versions.node.split(".")[0]) < 24) {
  console.error("Personal Assistant requires Node.js 24 or later.");
  process.exit(1);
}'

npm --prefix backend ci
npm --prefix frontend ci
npm --prefix backend run setup
