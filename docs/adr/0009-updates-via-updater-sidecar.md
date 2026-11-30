# 0009 — Updates from the admin page via an updater sidecar

- **Status:** Accepted
- **Date:** 2026-11-13

## Context

Budget Budget runs semi-productively from the `edge` image and is updated often. Updating should
be a click on the admin page, not an SSH session. Updating a container means talking to the
Docker daemon, which is root-equivalent access to the host. Watchtower, the usual tool, is
archived.

## Decision

- A separate **updater** service runs from the same image (different command) with the Docker
  socket, the project directory (read-only) and the host's registry login mounted. The app
  container never gets the socket.
- The updater has a tiny HTTP API (`/status`, `/check`, `/update`) that is only reachable inside
  the Compose network and requires a bearer token derived from `APP_SECRET` (HMAC), so there is
  nothing extra to configure. It can't run anything but its fixed steps.
- It finds its Compose project through the Compose labels on its own container and uses
  `docker compose` for everything, so `compose.yaml` stays the single source of truth.
- Update = pull → `pg_dump` backup → recreate `app` → wait for health → prune → replace itself.
  The updater can't recreate its own container while running, so it starts a short-lived helper
  container from the new image that runs `docker compose up -d --no-deps updater`.
- Only `app` and `updater` are updated from the UI. PostgreSQL stays as it is (`update.sh` also
  pulls minor `postgres:18` updates; major upgrades are manual).

## Consequences

- One image to build and publish; app and updater always come from the same version.
- The image carries the static Docker CLI and Compose plugin (~100 MB, a layer that rarely
  changes).
- Anyone who can use the app can trigger an update until there is authentication; afterwards the
  admin API is restricted to instance owners.
- No automatic rollback: migrations only go forward, so rolling back needs the backup. The UI
  keeps the failed update's log and names the backup file.
