#!/bin/sh
# Pulls and (re)starts the images named in compose.yaml and .env, from the
# command line. Backs up the database first, because new versions may run
# migrations. Once the admin page has pinned a version in .env
# (BUDGET_BUDGET_IMAGE=…:1.2.0), this keeps that version. Newer versions come
# from the admin page, or from a moving tag (:latest, :beta, :edge) in .env.
#
# Usage: ./update.sh            (run next to compose.yaml and .env)
#        KEEP_BACKUPS=30 ./update.sh
set -eu

cd "$(dirname "$0")"
KEEP_BACKUPS="${KEEP_BACKUPS:-14}"
mkdir -p data/backups

echo "→ Pulling images"
docker compose pull

if [ -n "$(docker compose ps --status running -q db)" ]; then
  backup="data/backups/budget-$(date -u +%Y-%m-%dT%H-%M-%S-000Z).sql.gz"
  echo "→ Backing up database to $backup"
  docker compose exec -T db pg_dump -U budget -d budget | gzip > "$backup"
  # Keep only the newest $KEEP_BACKUPS backups.
  ls -1t data/backups/*.sql.gz | tail -n +"$((KEEP_BACKUPS + 1))" | xargs -r rm --
fi

echo "→ Restarting"
docker compose up -d --remove-orphans

echo "→ Waiting for the app to become healthy"
container="$(docker compose ps -q app)"
for _ in $(seq 1 60); do
  status="$(docker inspect -f '{{.State.Health.Status}}' "$container" 2>/dev/null || echo unknown)"
  if [ "$status" = healthy ]; then
    version="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$container" | sed -n 's/^APP_VERSION=//p')"
    echo "✓ Budget Budget $version is up"
    docker image prune -f > /dev/null
    exit 0
  fi
  sleep 2
done

echo "✗ App did not become healthy. Logs:" >&2
docker compose logs --tail 50 app >&2
exit 1
