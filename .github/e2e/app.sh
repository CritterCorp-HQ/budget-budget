#!/bin/sh
# End-to-end test of the app without Docker images: starts the server and the updater straight
# from the sources (like `pnpm dev`, but without Vite), then checks the first-start flow: the
# bank sync scheduler runs, the first sign-up becomes the instance owner and closes registration,
# the owner can create a workspace (or, in single-person mode, has exactly one), and the app
# reaches the updater.
# Needs an EMPTY PostgreSQL database in DATABASE_URL (default: a fresh database "budget_e2e" on the
# server of `pnpm db:up`; CI passes a service container). The update flow, which needs images and
# Docker, is update.sh.
set -eu

repo="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$repo"
port="${E2E_PORT:-3100}"
updater_port="${E2E_UPDATER_PORT:-8100}"
base="http://localhost:$port"
work="$(mktemp -d)"

if [ -z "${DATABASE_URL:-}" ]; then
  docker compose -f compose.dev.yaml exec -T db dropdb -U budget --if-exists budget_e2e
  docker compose -f compose.dev.yaml exec -T db createdb -U budget budget_e2e
  DATABASE_URL=postgres://budget:budget@localhost:5432/budget_e2e
fi

export APP_URL="$base" PORT="$port" DATABASE_URL
unset SETUP_TOKEN
export APP_SECRET=e2e-secret-e2e-secret-e2e-secret-e2e
export UPDATER_URL="http://localhost:$updater_port"
export LOG_LEVEL=info PASSWORD_BREACH_CHECK=false INFLATION_DATA_FETCH=false

pids=""
cleanup() {
  status=$?
  for pid in $pids; do kill "$pid" 2> /dev/null || true; done
  if [ $status -ne 0 ]; then
    echo "--- server" >&2; tail -n 100 "$work/server.log" >&2 || true
    echo "--- updater" >&2; tail -n 100 "$work/updater.log" >&2 || true
  fi
}
trap cleanup EXIT

jar="$work/cookies"
status_of() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
wait_for() { # wait_for <description> <command>
  for _ in $(seq 1 60); do
    if sh -c "$2" > /dev/null 2>&1; then echo "✓ $1"; return 0; fi
    sleep 1
  done
  echo "✗ timed out waiting for: $1" >&2
  return 1
}

PORT="$updater_port" DATA_DIR="$work" node apps/updater/src/main.ts > "$work/updater.log" 2>&1 &
pids="$!"
node apps/server/src/main.ts > "$work/server.log" 2>&1 &
pids="$pids $!"

wait_for "app is up" "curl -fsS $base/api/health"
wait_for "bank sync scheduler started (pg-boss)" "grep -q 'bank sync scheduler started' $work/server.log"

setup_token=$(sed -n 's/^First-run setup token: //p' "$work/server.log" | tail -1)
[ -n "$setup_token" ]

setup_token=$(sed -n 's/^First-run setup token: //p' "$work/server.log" | tail -1)
[ -n "$setup_token" ]

# A fresh installation is open for exactly one sign-up: the owner's.
curl -fsS "$base/api/setup" | jq -e '.needed == true' > /dev/null
[ "$(status_of "$base/api/admin/system")" = 401 ]
curl -fsS -c "$jar" -b "$jar" -H "origin: $base" -H 'content-type: application/json' \
  -d '{"setupToken":"'"$setup_token"'","name":"Owner","email":"owner@example.com","password":"e2e-password-1"}' \
  "$base/api/auth/sign-up/email" > /dev/null
curl -fsS -b "$jar" "$base/api/me" | jq -e '.user.instanceRole == "owner"' > /dev/null
curl -fsS "$base/api/setup" | jq -e '.needed == false' > /dev/null
[ "$(status_of -H "origin: $base" -H 'content-type: application/json' \
  -d '{"name":"X","email":"x@example.com","password":"e2e-password-1"}' \
  "$base/api/auth/sign-up/email")" = 403 ]
echo "✓ first sign-up created the owner, sign-up is closed"

curl -fsS -b "$jar" "$base/api/admin/system" | jq -e '.updater.kind == "ok"' > /dev/null
echo "✓ app reaches the updater"

if curl -fsS -b "$jar" "$base/api/me" | jq -e '.singlePerson' > /dev/null; then
  # Single-person mode (docs/platform.md): the owner's workspace exists, a second one is refused.
  curl -fsS -b "$jar" "$base/api/me" |
    jq -e '.workspaces | length == 1 and .[0].role == "owner"' > /dev/null
  [ "$(status_of -b "$jar" -H "origin: $base" -H 'content-type: application/json' \
    -d '{"name":"Home"}' "$base/api/workspaces")" = 403 ]
  echo "✓ owner has exactly one workspace (single-person mode)"
else
  curl -fsS -b "$jar" -H "origin: $base" -H 'content-type: application/json' \
    -d '{"name":"Home"}' "$base/api/workspaces" | jq -e '.role == "owner"' > /dev/null
  curl -fsS -b "$jar" "$base/api/me" | jq -e '.workspaces | map(.name) == ["Home"]' > /dev/null
  echo "✓ owner created a workspace"
fi

# State-changing requests only from the app's own origin (ADR 0026), over a real HTTP connection
# with the owner's cookie. The route is harmless: an unknown invitation answers 404 once the guard
# lets the request through.
csrf_status() { status_of -b "$jar" -X POST "$@" "$base/api/invitations/none/accept"; }
[ "$(csrf_status -H "origin: $base")" = 404 ]
[ "$(csrf_status -H "origin: $base" -H "sec-fetch-site: same-origin")" = 404 ]
[ "$(csrf_status)" = 404 ] # no browser headers at all: curl, scripts
[ "$(csrf_status -H "origin: https://evil.example")" = 403 ]
[ "$(csrf_status -H "origin: http://evil.localhost:$port")" = 403 ] # same-site, other host
[ "$(csrf_status -H "origin: null")" = 403 ]
[ "$(csrf_status -H "sec-fetch-site: same-site")" = 403 ]
[ "$(csrf_status -H "sec-fetch-site: cross-site")" = 403 ]
# An empty form, as a <form method=post> sends it: the cookie travels, the content type is wrong.
[ "$(csrf_status -H "origin: $base" -H 'content-type: application/x-www-form-urlencoded')" = 415 ]
[ "$(status_of -b "$jar" -H "origin: https://evil.example" -H 'content-type: application/json' \
  -d '{}' "$base/api/auth/sign-out")" = 403 ]
curl -fsS -b "$jar" "$base/api/me" > /dev/null # still signed in
echo "✓ requests from other origins are refused, own origin and curl work"
