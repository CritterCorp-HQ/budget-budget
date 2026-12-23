#!/bin/sh
# End-to-end test of the deployment: starts compose.yaml with image v1, creates the
# instance owner (the admin API requires one), then lets the updater (via the app's
# admin API) roll out v2 and update itself. Then switches to the dev channel (local tag
# budget-budget:edge = v3), which pins v3 in .env.
# Expects local images budget-budget:e2e-v1, budget-budget:e2e-v2 and budget-budget:e2e-v3.
set -eu

repo="$(cd "$(dirname "$0")/../.." && pwd)"
work="$(mktemp -d)"
cp "$repo/compose.yaml" "$work/"
cd "$work"
mkdir docker-config
cat > .env <<ENV
APP_URL=http://localhost:3000
SETUP_TOKEN=e2e-setup-token-e2e-setup-token-1234
APP_SECRET=e2e-secret-e2e-secret-e2e-secret-e2e
POSTGRES_PASSWORD=e2e
BUDGET_BUDGET_IMAGE=budget-budget:e2e
PUBLISH=3000
UPDATER_PULL=false
# The images are built locally and have no signature; the last step switches verification on.
UPDATER_VERIFY=false
UPDATE_CHECK_INTERVAL_MINUTES=0
INFLATION_DATA_FETCH=false
DOCKER_CONFIG_DIR=$work/docker-config
ENV

trap 'status=$?; if [ $status -ne 0 ]; then docker compose ps -a; docker compose logs --tail 100; fi' EXIT

# Session cookie of the instance owner, created below.
jar="$work/cookies"
api() { curl -fsS -b "$jar" -X "$1" "http://localhost:3000/api$2"; }
api_json() { # api_json <path> <json>: POST with a JSON body
  curl -fsS -b "$jar" -H 'content-type: application/json' -d "$2" "http://localhost:3000/api$1"
}
auth_post() { # auth_post <path> <json>: like the browser, with the app's origin
  curl -fsS -c "$jar" -b "$jar" -H 'origin: http://localhost:3000' \
    -H 'content-type: application/json' -d "$2" "http://localhost:3000/api/auth/$1"
}
status_of() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
wait_for() { # wait_for <description> <command>
  for _ in $(seq 1 60); do
    if sh -c "$2" > /dev/null 2>&1; then echo "✓ $1"; return 0; fi
    sleep 2
  done
  echo "✗ timed out waiting for: $1" >&2
  return 1
}

docker tag budget-budget:e2e-v1 budget-budget:e2e
docker compose up --detach --wait
api GET /health | jq -e '. == {status:"ok"}' > /dev/null
echo "✓ v1 is running"
# A failing scheduler doesn't stop the app (main.ts), so check that it really started.
wait_for "bank sync scheduler started (pg-boss)" \
  "docker compose logs app | grep -q 'bank sync scheduler started'"

# A fresh installation is open for exactly one sign-up: the owner's.
curl -fsS localhost:3000/api/setup | jq -e '.needed == true' > /dev/null
[ "$(status_of localhost:3000/api/admin/system)" = 401 ]
auth_post sign-up/email '{"setupToken":"e2e-setup-token-e2e-setup-token-1234","name":"Owner","email":"owner@example.com","password":"e2e-password-1"}' > /dev/null
api GET /me | jq -e '.user.instanceRole == "owner"' > /dev/null
curl -fsS localhost:3000/api/setup | jq -e '.needed == false' > /dev/null
[ "$(status_of -H 'origin: http://localhost:3000' -H 'content-type: application/json' \
  -d '{"name":"X","email":"x@example.com","password":"e2e-password-1"}' \
  localhost:3000/api/auth/sign-up/email)" = 403 ]
echo "✓ first sign-up created the owner, sign-up is closed"

# A page on another origin can't change anything, even with the owner's cookie (ADR 0026).
[ "$(status_of -b "$jar" -X POST -H 'origin: https://evil.example' localhost:3000/api/admin/system/check)" = 403 ]
[ "$(status_of -b "$jar" -X POST -H 'sec-fetch-site: same-site' localhost:3000/api/admin/system/check)" = 403 ]
echo "✓ requests from other origins are refused"

# Sign out and back in: only here does the sign-in run on postgres-js against a real PostgreSQL.
auth_post sign-out '{}' > /dev/null
[ "$(status_of -b "$jar" localhost:3000/api/me)" = 401 ]
[ "$(status_of -H 'origin: http://localhost:3000' -H 'content-type: application/json' \
  -d '{"email":"owner@example.com","password":"wrong-password-1"}' \
  localhost:3000/api/auth/sign-in/email)" = 401 ]
auth_post sign-in/email '{"email":"owner@example.com","password":"e2e-password-1"}' > /dev/null
api GET /admin/system | jq -e '.version == "e2e-v1"' > /dev/null
api GET /me | jq -e '.user.instanceRole == "owner"' > /dev/null
echo "✓ sign-in works after signing out, a wrong password is refused"

api GET /admin/system | jq -e '.updater.kind == "ok"' > /dev/null
echo "✓ app reaches the updater"

docker tag budget-budget:e2e-v2 budget-budget:e2e
api POST /admin/system/check |
  jq -e '.updater.status.available.version == "e2e-v2" and .updater.status.available.migrations.problems == []' > /dev/null
echo "✓ updater sees v2"

api POST /admin/system/update > /dev/null
wait_for "app runs v2" "curl -fsS -b '$jar' localhost:3000/api/admin/system | jq -e '.version == \"e2e-v2\"'"
wait_for "update recorded as successful" \
  "curl -fsS -b $jar localhost:3000/api/admin/system | jq -e '.updater.status.lastUpdate.ok == true and .updater.status.state == \"idle\"'"

v2="$(docker image inspect -f '{{.Id}}' budget-budget:e2e-v2)"
wait_for "updater replaced itself with v2" \
  "[ \"\$(docker inspect -f '{{.Image}}' \$(docker compose ps -q updater))\" = '$v2' ]"
wait_for "updater is back and remembers the update" \
  "curl -fsS -b $jar localhost:3000/api/admin/system | jq -e '.updater.kind == \"ok\" and .updater.status.lastUpdate.to == \"e2e-v2\"'"

# The owner's login survived the update (sessions live in the database).
api GET /me | jq -e '.user.email == "owner@example.com"' > /dev/null
echo "✓ session and account survived the update"

# Read through the root updater, since the CI runner cannot traverse /data.
docker compose exec -T updater sh -ec '
  test "$(stat -c %a /data)" = 700
  test "$(stat -c %a /data/backups)" = 700
  test "$(stat -c %a /data/backups/*.sql.gz)" = 600
  gunzip -c /data/backups/*.sql.gz
' | docker compose exec -T db sh -ec '
  createdb -U budget restore_test
  psql -v ON_ERROR_STOP=1 -q -U budget -d restore_test
  test "$(psql -At -U budget -d restore_test -c "select count(*) from users")" = 1
  test "$(psql -At -U budget -d restore_test -c "select count(*) from sessions")" = 0
  test "$(psql -At -U budget -d restore_test -c "select count(*) from verifications")" = 0
  if psql -At -U budget -d restore_test -c "\dt public.*" | grep -q "|known_devices|"; then
    test "$(psql -At -U budget -d restore_test -c "select count(*) from known_devices")" = 0
  fi
  dropdb -U budget restore_test
'
echo "✓ database backup written"

# Update channels: the dev channel follows the moving tag :edge and pins the exact build.
docker tag budget-budget:e2e-v3 budget-budget:edge
api_json /admin/system/channel '{"channel":"dev"}' |
  jq -e '.updater.status.channel == "dev" and .updater.status.available.version == "e2e-v3"' > /dev/null
echo "✓ dev channel offers v3"

api POST /admin/system/update > /dev/null
wait_for "app runs v3" "curl -fsS -b '$jar' localhost:3000/api/admin/system | jq -e '.version == \"e2e-v3\"'"
# The tag that pins this build: sha-<commit>, or the version for a release build.
pinned="$(jq -r .imageTag "$repo/release-info.json")"
grep -qx "BUDGET_BUDGET_IMAGE=budget-budget:$pinned" .env
echo "✓ .env pins the installed build: $(grep '^BUDGET_BUDGET_IMAGE=' .env)"
v3="$(docker image inspect -f '{{.Id}}' budget-budget:e2e-v3)"
wait_for "updater replaced itself with v3 and remembers the channel" \
  "[ \"\$(docker inspect -f '{{.Image}}' \$(docker compose ps -q updater))\" = '$v3' ] &&
   curl -fsS -b $jar localhost:3000/api/admin/system | jq -e '.updater.status.channel == \"dev\" and .updater.status.available == null'"

# A plain `docker compose up -d` keeps the pinned version.
docker compose up --detach --wait
api GET /admin/system | jq -e '.version == "e2e-v3"' > /dev/null
echo "✓ docker compose up keeps v3"

# No update without a valid migration path: a build whose applied migration was edited.
docker build --quiet --tag budget-budget:e2e-bad - > /dev/null <<'DOCKERFILE'
FROM budget-budget:e2e-v3
USER root
RUN echo "-- edited after it was applied" >> /app/apps/server/drizzle/0000_init.sql
USER node
DOCKERFILE
docker tag budget-budget:e2e-bad budget-budget:edge
api POST /admin/system/check |
  jq -e '.updater.status.available.migrations.problems | length == 1' > /dev/null
echo "✓ updater sees the broken migration path"
api POST /admin/system/update > /dev/null
wait_for "update refused" \
  "curl -fsS -b $jar localhost:3000/api/admin/system | jq -e '.updater.status.state == \"failed\" and (.updater.status.lastError | test(\"no valid migration path\"))'"
api GET /admin/system | jq -e '.version == "e2e-v3"' > /dev/null
grep -qx "BUDGET_BUDGET_IMAGE=budget-budget:$pinned" .env
echo "✓ blocked update changed nothing"

# Signature verification (ADR 0025) is on unless switched off: an image without a registry
# signature, like every local image here (whether or not Docker gives it a digest), is refused
# before anything runs from it. The signature of real images can't be checked here; the unit tests
# cover the policy and CI checks every signature it makes.
grep -v '^UPDATER_VERIFY=' .env > .env.next
echo 'UPDATER_VERIFY=true' >> .env.next
mv .env.next .env
docker compose up --detach --wait updater
wait_for "updater is back with verification on" \
  "curl -fsS -b $jar localhost:3000/api/admin/system | jq -e '.updater.kind == \"ok\" and .updater.status.verification.enabled == true'"
refused="$(api POST /admin/system/check)"
echo "$refused" | jq -e '.updater.status | .state == "failed" and .available == null and (.verification.rejected.reason | length > 0) and (.lastError | test("signature"))' > /dev/null ||
  { echo "✗ expected a refusal, got: $(echo "$refused" | jq -c .updater.status)" >&2; exit 1; }
echo "✓ unverifiable image refused"
api POST /admin/system/update > /dev/null
# Nothing to install: the refused image's tag went back to the running one (with pulling on, the
# next pull is refused again). No backup, no restart; the update record is still the one for v3.
sleep 3
status="$(api GET /admin/system | jq -c .updater.status)"
echo "$status" | jq -e '.state == "idle" and .available == null and .current.version == "e2e-v3" and .lastUpdate.to == "e2e-v3" and .lastUpdate.ok == true' > /dev/null ||
  { echo "✗ unexpected updater status: $status" >&2; exit 1; }
# The refused image no longer sits under the channel tag, so `docker compose` can't start it.
[ "$(docker image inspect -f '{{.Id}}' budget-budget:edge)" = "$v3" ]
api GET /admin/system | jq -e '.version == "e2e-v3"' > /dev/null
grep -qx "BUDGET_BUDGET_IMAGE=budget-budget:$pinned" .env
echo "✓ refused update changed nothing"

docker compose down --volumes
