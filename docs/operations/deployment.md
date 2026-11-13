# Deployment

Requirement: [R6](../vision.md#hard-requirements). Budget Budget ships as one Docker image that
serves the web app, the API and runs the importer. It needs PostgreSQL.

> **No login yet.** Until authentication lands (roadmap M1), anyone who can reach the app can use
> it. Keep it on localhost/LAN or behind a reverse proxy with its own authentication.

## Images

Built by GitHub Actions ([`ci.yml`](../../.github/workflows/ci.yml)) for `linux/amd64` and
`linux/arm64` and pushed to `ghcr.io/frdnspnzr/budget-budget`:

| Tag                      | Contents                                                |
| ------------------------ | ------------------------------------------------------- |
| `edge`                   | newest commit on `main` — the testing channel           |
| `sha-<commit>`           | a specific commit on `main` (for pinning and rollback)  |
| `1.2.3`, `1.2`, `latest` | releases, from git tags `v1.2.3` (once we cut releases) |

The UI and `/api/health` show the running version (`main@<commit>` or the release tag).

The repository is private, so the images are too. Log in on the server once:

```sh
# GitHub → Settings → Developer settings → Personal access tokens (classic),
# scope "read:packages" only
echo <token> | docker login ghcr.io -u Frdnspnzr --password-stdin
```

## Install

On the server, in a directory such as `/opt/budget-budget`, you need three files from the
repository: [`compose.yaml`](../../compose.yaml), [`.env.example`](../../.env.example) →
`.env`, and [`update.sh`](../../update.sh).

```sh
cp .env.example .env
# edit .env:
#   APP_URL            URL you open Budget Budget at, e.g. https://budget.example.com
#   APP_SECRET         openssl rand -base64 48
#   POSTGRES_PASSWORD  any strong password
#   PUBLISH            optional, e.g. 3000 to listen on all interfaces (default 127.0.0.1:3000)
docker compose up -d
```

Database migrations run automatically when the container starts.

## Updating

```sh
./update.sh
```

It pulls the newest image of the configured channel, dumps the database to
`backups/budget-<timestamp>.sql.gz` (keeps the newest 14, `KEEP_BACKUPS` to change), restarts,
and waits until the app reports healthy — or prints the logs if it doesn't. Run it by hand
whenever you want the latest state, or from cron for automatic updates:

```cron
0 4 * * * cd /opt/budget-budget && ./update.sh >> update.log 2>&1
```

### Rolling back

Migrations only go forward, so rolling back means old image **and** old database:

```sh
# 1. pin the previous version in .env, e.g. BUDGET_BUDGET_IMAGE=ghcr.io/frdnspnzr/budget-budget:sha-abc1234
# 2. restore the backup taken before the update
docker compose stop app
gunzip -c backups/budget-<timestamp>.sql.gz | docker compose exec -T db \
  sh -c 'dropdb -U budget budget && createdb -U budget budget && psql -q -U budget -d budget'
docker compose up -d
```

## Configuration

| Variable              | Required              | Default                 | Purpose                                                                                                                                               |
| --------------------- | --------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `APP_URL`             | yes                   | `http://localhost:3000` | Public URL; used for the bank redirect and links                                                                                                      |
| `APP_SECRET`          | yes                   | —                       | ≥ 32 chars. Signs sessions and encrypts stored credentials. **Changing it makes stored bank credentials unreadable** — they have to be entered again. |
| `POSTGRES_PASSWORD`   | yes (Compose)         | —                       | Password of the bundled PostgreSQL                                                                                                                    |
| `BUDGET_BUDGET_IMAGE` | no (Compose)          | `…/budget-budget:edge`  | Image and channel to run                                                                                                                              |
| `PUBLISH`             | no (Compose)          | `127.0.0.1:3000`        | Host address/port the app is published on                                                                                                             |
| `DATABASE_URL`        | yes (without Compose) | —                       | PostgreSQL connection string                                                                                                                          |
| `PORT`                | no                    | `3000`                  | HTTP port inside the container                                                                                                                        |
| `LOG_LEVEL`           | no                    | `info`                  | `fatal` … `trace`                                                                                                                                     |

Everything else is configured in the UI.

## Reverse proxy

Run behind a TLS-terminating reverse proxy (Caddy, Traefik, nginx) for anything beyond localhost.
`APP_URL` must match the URL users open, because it becomes the Enable Banking redirect URL.

## Health

- `GET /api/health` → `200 {"status":"ok","version":"…"}` or `503` when the database is
  unreachable.
- The image has a Docker `HEALTHCHECK` on that endpoint.
- Import runs report to Healthchecks if configured — see
  [healthchecks.md](../integrations/healthchecks.md).

## Backups

All state is in PostgreSQL. `update.sh` backs up before every update; for regular backups use
the same command:

```sh
docker compose exec -T db pg_dump -U budget -d budget | gzip > backup.sql.gz
```

Keep `APP_SECRET` with the backups — without it, stored bank credentials can't be decrypted.

## Building the image yourself

```sh
docker build -t budget-budget:local --build-arg APP_VERSION=local .
BUDGET_BUDGET_IMAGE=budget-budget:local docker compose up -d
```
