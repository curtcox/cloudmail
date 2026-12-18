#!/usr/bin/env bash
# The server the end-to-end tests run against: wrangler dev in local mode with a fresh database,
# its own port and its own state directory, so it can run beside `pnpm dev`.
set -euo pipefail
cd "$(dirname "$0")/../.."
port="${E2E_PORT:-8799}"
state="$PWD/e2e/.state"
rm -rf "$state"
pnpm --filter @cloudmail/ui build >/dev/null
pnpm --filter @cloudmail/ui run build:embed >/dev/null
cd worker
pnpm exec wrangler d1 migrations apply DB --local --persist-to "$state" >/dev/null
exec pnpm exec wrangler dev --port "$port" --inspector-port "$((port + 1))" --persist-to "$state" --show-interactive-dev-session=false
