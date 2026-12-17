#!/bin/sh
# Pulls and (re)starts the images named in compose.yaml and .env, from the
# command line. Backs up the database first, because new versions may run
# migrations. Once the admin page has pinned a version in .env
# (BUDGET_BUDGET_IMAGE=…:1.2.0), this keeps that version. Newer versions come
# from the admin page, or from a moving tag (:latest, :beta, :edge) in .env.
#
# Pulled images must be signed by this project's release workflow (docs/adr/0025-...): they are
# checked with the cosign of the updater container that is already running, before the app is
# touched. Nothing is checked for images you built locally, and nothing while the running updater
# is from before this check (the first update to a version that has it, as before).
#
# Usage: ./update.sh            (run next to compose.yaml and .env)
#        KEEP_BACKUPS=30 ./update.sh
#        SKIP_VERIFY=true ./update.sh   (fork or own registry: don't check signatures)
set -eu

cd "$(dirname "$0")"
KEEP_BACKUPS="${KEEP_BACKUPS:-14}"
umask 077
for dir in data data/backups; do
  [ ! -L "$dir" ] || exit 1
  mkdir -p "$dir"
  chmod 700 "$dir"
done
find data/backups -maxdepth 1 -type f -name '*.sql.gz' -exec chmod 600 {} +

# The images of this project that compose runs (not PostgreSQL), and what their tags point to now,
# so a refused pull can put the tags back.
images="$(docker compose config --images | sort -u | grep '/budget-budget[:@]' || true)"
tags="$(mktemp)"
trap 'rm -f "$tags"' EXIT
for image in $images; do
  id="$(docker image inspect --format '{{.Id}}' "$image" 2>/dev/null || true)"
  [ -z "$id" ] || echo "$image $id" >> "$tags"
done

echo "→ Pulling images"
docker compose pull

refuse() {
  echo "✗ $1" >&2
  # Whatever was pulled must not be what `docker compose up` starts later.
  while read -r image id; do docker tag "$id" "$image"; done < "$tags"
  exit 1
}

verify_images() {
  if [ "${SKIP_VERIFY:-false}" = true ]; then
    echo "! Not checking image signatures (SKIP_VERIFY=true)"
    return 0
  fi
  updater="$(docker compose ps -q updater)"
  if [ -z "$updater" ] || ! docker exec "$updater" test -f /app/apps/updater/scripts/verify-image.ts; then
    echo "! The running updater can't check signatures yet (older version): not checking them this time"
    return 0
  fi
  for image in $images; do
    digests="$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$image")"
    if [ -z "$digests" ]; then
      echo "- $image was not pulled from a registry, signature not checked"
      continue
    fi
    ok=false
    for digest in $digests; do
      if docker exec "$updater" node /app/apps/updater/scripts/verify-image.ts "$digest"; then
        ok=true
        break
      fi
    done
    [ "$ok" = true ] || refuse "$image is not signed by this project's release workflow, nothing was changed."
  done
}

echo "→ Checking image signatures"
verify_images

if [ -n "$(docker compose ps --status running -q db)" ]; then
  backup="data/backups/budget-$(date -u +%Y-%m-%dT%H-%M-%S-000Z).sql.gz"
  echo "→ Backing up database to $backup"
  # Alpine's shell supports pipefail so a failed pg_dump stops the update too.
  (
    set -C
    docker compose exec -T db sh -ec '
      set -o pipefail
      pg_dump -U budget -d budget \
        --exclude-table-data=public.sessions --exclude-table-data=public.verifications --exclude-table-data=public.known_devices | gzip
    ' > "$backup"
  )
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
