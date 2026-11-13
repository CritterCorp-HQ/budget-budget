#!/bin/sh
# End-to-end test of the deployment: starts compose.yaml with image v1, then
# lets the updater (via the app's admin API) roll out v2 and update itself.
# Expects local images budget-budget:e2e-v1 and budget-budget:e2e-v2.
set -eu

repo="$(cd "$(dirname "$0")/../.." && pwd)"
work="$(mktemp -d)"
cp "$repo/compose.yaml" "$work/"
cd "$work"
mkdir docker-config
cat > .env <<ENV
APP_URL=http://localhost:3000
APP_SECRET=e2e-secret-e2e-secret-e2e-secret-e2e
POSTGRES_PASSWORD=e2e
BUDGET_BUDGET_IMAGE=budget-budget:e2e
PUBLISH=3000
UPDATER_PULL=false
UPDATE_CHECK_INTERVAL_MINUTES=0
DOCKER_CONFIG_DIR=$work/docker-config
ENV

trap 'status=$?; if [ $status -ne 0 ]; then docker compose ps -a; docker compose logs --tail 100; fi' EXIT

api() { curl -fsS -X "$1" "http://localhost:3000/api$2"; }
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
api GET /health | grep -q '"version":"e2e-v1"'
echo "✓ v1 is running"

api GET /admin/system | jq -e '.updater.kind == "ok"' > /dev/null
echo "✓ app reaches the updater"

docker tag budget-budget:e2e-v2 budget-budget:e2e
api POST /admin/system/check | jq -e '.updater.status.available.version == "e2e-v2"' > /dev/null
echo "✓ updater sees v2"

api POST /admin/system/update > /dev/null
wait_for "app runs v2" "curl -fsS localhost:3000/api/health | grep -q '\"version\":\"e2e-v2\"'"
wait_for "update recorded as successful" \
  "curl -fsS localhost:3000/api/admin/system | jq -e '.updater.status.lastUpdate.ok == true and .updater.status.state == \"idle\"'"

v2="$(docker image inspect -f '{{.Id}}' budget-budget:e2e-v2)"
wait_for "updater replaced itself with v2" \
  "[ \"\$(docker inspect -f '{{.Image}}' \$(docker compose ps -q updater))\" = '$v2' ]"
wait_for "updater is back and remembers the update" \
  "curl -fsS localhost:3000/api/admin/system | jq -e '.updater.kind == \"ok\" and .updater.status.lastUpdate.to == \"e2e-v2\"'"

ls data/backups/*.sql.gz > /dev/null
gunzip -c data/backups/*.sql.gz | grep -q "PostgreSQL database dump"
echo "✓ database backup written"

docker compose down --volumes
