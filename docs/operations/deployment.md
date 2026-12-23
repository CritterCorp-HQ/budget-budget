# Deployment

Requirement: [R6](../vision.md#hard-requirements). Budget Budget ships as one Docker image that
serves the web app, the API and runs the importer. It needs PostgreSQL.

## Images

Built by GitHub Actions ([`ci.yml`](../../.github/workflows/ci.yml)) for `linux/amd64` and
`linux/arm64` and pushed to `ghcr.io/crittercorp-hq/budget-budget`:

| Tag            | Contents                                                 |
| -------------- | -------------------------------------------------------- |
| `latest`       | newest stable release — channel **Stable** (the default) |
| `beta`         | newest release or pre-release — channel **Beta**         |
| `edge`         | newest commit on `main` — channel **Dev**                |
| `1.2.3`, `1.2` | a stable release                                         |
| `1.3.0-beta.1` | a pre-release                                            |
| `sha-<commit>` | a specific commit on `main`                              |

Releases are cut by hand ([releasing.md](releasing.md), [ADR 0018](../adr/0018-release-channels.md)).
The owner’s system page and authenticated `/api/admin/system` show the running version (`v1.2.3` or `main@<commit>`).

Every image is **signed** by CI ([signed images](#signed-images)); the updater only installs
signed ones.

The repository is private, so the images are too. Log in on the server once:

```sh
# GitHub → Settings → Developer settings → Personal access tokens (classic),
# scope "read:packages" only
echo <token> | docker login ghcr.io -u <github-user> --password-stdin
```

## Install

Works on any Linux host with Docker and the Compose plugin — a VM, bare metal, or a Proxmox LXC
(for Docker inside an unprivileged LXC, enable the container's `nesting` and `keyctl` features).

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

## First start: create the owner account

Run `docker compose logs app` and copy the latest **First-run setup token**. Enter it on
the setup page to create the instance owner, who can manage the installation and updates.
Keep logs private. Each process generates a new token on startup while no users exist.
For multiple replicas or automated provisioning, set the same random `SETUP_TOKEN` on all
replicas before startup (`openssl rand -hex 32`). Configured tokens are never printed.
Once the owner exists, the token no longer works and you can remove it from the environment.

Open it at the address set in `APP_URL` (see [reverse proxy](#reverse-proxy)), otherwise the
login rejects the request.

Afterwards sign-up is closed. Further people join only through an invitation link that a budget
owner creates on the budget's **Members** page; opening the link lets them create an account.
Passwords need at least 12 characters and must not appear in known data breaches (the check asks
Have I Been Pwned and sends only a 5-character hash prefix; if the service is unreachable the
password is accepted; `PASSWORD_BREACH_CHECK=false` turns it off). Everyone can change their
password under **Konto & Sicherheit**; that signs out all other devices. There is no password
_reset_ yet (it needs email or a CLI command, both not built); keep the owner's password safe.

## Sessions and users

Everyone sees and ends their own sessions under **Konto & Sicherheit** ("Aktive Sitzungen", also
"Überall sonst abmelden"). A session ends after 7 days without use and in any case 30 days after
signing in ([ADR 0024](../adr/0024-sessions-and-user-management.md)).

The instance owner finds **Benutzer** in the user menu: all accounts with 2FA state, last
activity and budgets. **Deactivate** blocks sign-in and ends all sessions of the person at once
(also when someone left the household, or after a compromise); **Activate** undoes it. **Delete**
removes the account for good. It is refused while the person is the last owner of a budget other
people use (they have to make someone else owner on the budget's Members page first), and asks
for confirmation if budgets only they belong to would be deleted too. The instance owner can't
be deactivated or deleted. If a person can't be asked to hand over a budget, deactivating them is
the way; or edit the database yourself.

## Two-factor authentication

Every user can turn on a TOTP second factor for their own account under **Konto & Sicherheit** in
the user menu ([ADR 0021](../adr/0021-two-factor-authentication-with-totp.md)); nothing is
enforced. Operators should know:

- The TOTP secrets and backup codes are encrypted with a key derived from `APP_SECRET`. If
  `APP_SECRET` changes, users with 2FA can't pass the second step until you disable it for them
  (below). Store `APP_SECRET` [separately from backups](#backups).
- Brute-force protection relies on better-auth's rate limiter (always on), keyed by the client
  IP. Behind a reverse proxy, set [`TRUSTED_PROXIES`](#client-ip-and-trusted_proxies), otherwise
  all users share the proxy's limit. In addition, five wrong codes void the login attempt and ten
  in a row lock the account for 15 minutes.

### Wrong-password lockout

Besides the per-IP limit, wrong passwords are counted **per account** ([ADR 0034](../adr/0034-known-device-backoff.md)):
from the fifth attempt the account is blocked for 30 s, doubling up to 15 min, regardless of the
source IP (unknown emails behave the same). After a full sign-in, that browser uses a separate
counter for 90 days, even after logout. A correct password resets only the counter used.
A new browser can still be locked out by guesses from elsewhere. To reset the account
and all its device counters:

```sh
docker compose exec app node src/auth/clear-sign-in-lock-cli.ts person@example.com
```

### Lost two-factor device

A user who lost the authenticator app **and** the backup codes can't sign in. As the operator,
disable their second factor (this also signs them out everywhere); they then log in with the
password and can set up 2FA again:

```sh
docker compose exec app node src/auth/disable-2fa-cli.ts person@example.com
```

Without the CLI, the same in SQL (`docker compose exec db psql -U budget -d budget`):

```sql
begin;
update users set two_factor_enabled = false where email = 'person@example.com';
delete from two_factors where user_id = (select id from users where email = 'person@example.com');
delete from sessions where user_id = (select id from users where email = 'person@example.com');
commit;
```

If the owner themselves is locked out, this is also the way back in.

## Updating

### From the admin page

Open **System** (gear icon in the header; it gets a dot when an update is available). The page
shows the running version, the **update channel**, and whether the channel has something newer.
The updater checks hourly, or when you click **Nach Updates suchen**. For an available update,
the page lists the release notes of every release between your version and the new one. On
Dev, it lists the commits instead. **Jetzt aktualisieren**:

1. pulls the image of the chosen channel and **verifies its signature**
   ([below](#signed-images)); an image that fails is refused and nothing runs from it,
2. dumps the database to `data/backups/budget-<timestamp>-before-<version>.sql.gz` (keeps the
   newest `KEEP_BACKUPS`, default 14),
3. pins the new version in `.env` (`BUDGET_BUDGET_IMAGE=…:1.2.3` or `…:sha-<commit>`),
   recreates the `app` container and waits until it reports healthy,
4. removes unused images and finally replaces the updater itself with the new image.

The page reloads itself once the new version answers.

**Safeguards** ([ADR 0019](../adr/0019-migration-path-check.md)):

- **Valid migration path.** Before an update, the updater compares the new version's migrations
  with the ones the database has. If a version doesn't know an applied migration (an older
  version, or a build from another branch), if an applied migration was edited, or if a new
  migration would be skipped, the update is **blocked** and the page says why. Nothing is
  changed.
- **Automatic rollback.** If the new version doesn't become healthy and the database is
  unchanged, the updater starts the previous version again. That is the case when a migration
  fails, because the migrations run in one transaction. If migrations already went through,
  the update is marked as failed with its log, and the backup is the way back (below).

#### Signed images

Requirement: only images built by this repository's release workflow can be installed
([ADR 0025](../adr/0025-signed-images-and-verified-updates.md)). The updater ships
[cosign](https://github.com/sigstore/cosign) and, after every pull and **before anything is run
from the new image** (even the hourly check starts a short-lived container of it), checks that the
image's digest carries a keyless signature from `ci.yml` (or `release.yml`) of
`CritterCorp-HQ/budget-budget` on `main` or a release tag, issued for GitHub's OIDC token. Without it,
the update is refused: the System page shows a red message with the reason, nothing is backed up,
changed or restarted, and the local tag goes back to the running image.

- **What it needs:** outbound HTTPS to the registry and to Sigstore's TUF repository
  (`tuf-repo-cdn.sigstore.dev`), and the same registry login as for pulling. If either isn't
  reachable the check fails and updates are refused until it is, and the page says so. Nothing
  needs configuring, the policy is part of the updater.
- **Forks and self-built images:** `UPDATER_VERIFY=false` in `.env` (then
  `docker compose up -d`) turns the check off; the page shows a warning. Locally built images
  need `UPDATER_PULL=false` anyway.
- **Updating an older installation.** An updater from before this check can't verify anything. It
  updates as it always did and **trusts the registry for that one update**; the version it
  installs verifies everything after. Nothing has to be changed in `compose.yaml` or `.env`. To
  verify that first update yourself, run the
  [`cosign verify` command](releasing.md#verifying-an-image-by-hand) on the new image first.
  Until a signed release exists, Stable and Beta installations of a verifying updater see
  "Update refused" for the old, unsigned releases; the Dev channel is signed from the first build.
- **`update.sh`** runs the same check with the cosign of the running updater container, before
  the app is touched, and puts the image tags back if it fails. Skipped for images that weren't
  pulled from a registry, and while the running updater predates the check.
  `SKIP_VERIFY=true ./update.sh` skips it on purpose.

#### Update channels

| Channel | Follows  | Gets                                                 |
| ------- | -------- | ---------------------------------------------------- |
| Stable  | `latest` | releases                                             |
| Beta    | `beta`   | pre-releases and releases, whichever is newer        |
| Dev     | `edge`   | every merge to `main`, without waiting for a release |

The channel is saved in `data/updater-state.json`, so you choose it once. Until then, it is
derived from the image tag in `.env`. Switching to a channel that is _behind_ your version (for
example from Dev to Stable) installs nothing. Database migrations only go forward, so the
version stays until the channel has caught up, and the page says so.

To switch channels, the updater must be able to write `.env`: the project directory is mounted
writable (`- .:/project` in `compose.yaml`). **Installations from before channels** mount it
read-only (`.:/project:ro`). Remove the `:ro` on the server and run `docker compose up -d`. Edit
only that line, or set `BUDGET_BUDGET_IMAGE` in `.env` first if you replace the whole
`compose.yaml`: its default image is now `latest` instead of `edge`. Until then, the page
explains this and updates work as before.

This is done by the `updater` service in `compose.yaml` — the same image started with a different
command ([ADR 0009](../adr/0009-updates-via-updater-sidecar.md)). It has the Docker socket mounted,
which is root-equivalent access to the host, but it is only reachable inside the Compose network,
requires a token derived from `APP_SECRET`, and can only check and update. If you don't want it,
remove the `updater` service and the app's `UPDATER_URL`.

The updater pulls with the host's registry login: `DOCKER_CONFIG_DIR` (default `/root/.docker`)
must be the `.docker` directory of the user who ran `docker login ghcr.io`.

### From the command line

Run this as the owner of the backup directory (normally root), with access to Docker and
the registry login. Refresh the host copy of `update.sh` when upgrading older installations.

```sh
./update.sh
```

Same steps (including the [signature check](#signed-images)) for all services (including `db` image updates within PostgreSQL 18), backups in
`data/backups/` as well. It runs the image that `.env` names. Once the admin page has pinned a
version there, that is exactly that version, so it does not move to newer releases. To change the
version from the command line, set `BUDGET_BUDGET_IMAGE` (a pinned tag, or a moving one like
`:latest` to follow a channel with cron). Useful when the app itself is broken, or from cron:

```cron
0 4 * * * cd /opt/budget-budget && ./update.sh >> update.log 2>&1
```

### Rolling back

Migrations only go forward, so rolling back means old image **and** old database.
Run as the backup directory owner (normally root). Restoring a [new backup](#backups)
signs everyone out. Check the archive before dropping the database.

```sh
# 1. pin the previous version in .env, e.g. BUDGET_BUDGET_IMAGE=ghcr.io/crittercorp-hq/budget-budget:1.2.0
#    (the update log names the previous image)
# 2. restore the backup taken before the update
backup=data/backups/REPLACE_WITH_FILENAME.sql.gz
gunzip -t "$backup" || exit 1
docker compose stop app
gunzip -c "$backup" | docker compose exec -T db \
  sh -c 'dropdb -U budget budget && createdb -U budget budget && psql -v ON_ERROR_STOP=1 -q -U budget -d budget' || exit 1
docker compose up -d
```

### Moving to `ghcr.io/crittercorp-hq` (once)

The repository moved from `Frdnspnzr` to the `CritterCorp-HQ` organization. Images are published
under `ghcr.io/crittercorp-hq/budget-budget` from then on, and the updater only accepts images signed
by the workflows of `CritterCorp-HQ/budget-budget`. An installation still running an image from
`ghcr.io/frdnspnzr/budget-budget` can't follow that by itself: it looks for updates under the old
name and its updater only knows the old signing identity. Switch it once by hand:

```sh
cd /opt/budget-budget
# 1. back up first (see Backups below)
# 2. point .env at the new name, keeping the tag (channel or pinned version)
sed -i 's#ghcr.io/frdnspnzr/#ghcr.io/crittercorp-hq/#' .env
# 3. pull and start app and updater from the new name; migrations run on start
docker compose pull && docker compose up -d
```

If `.env` doesn't set `BUDGET_BUDGET_IMAGE`, the new `compose.yaml` already has the new name. The
tag has to exist under the new name: `edge` and `sha-<commit>` from the first build on `main`,
`latest` and `beta` from the first release after the move. From then on updates work as before.

## Configuration

| Variable                        | Required              | Default                  | Purpose                                                                                                                                                                                                                                                                                            |
| ------------------------------- | --------------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `APP_URL`                       | yes                   | `http://localhost:3000`  | Public URL, exactly as users open it (scheme, host, port): the only origin that may change data ([reverse proxy](#reverse-proxy)); bank redirect and links                                                                                                                                         |
| `SETUP_TOKEN`                   | no                    | generated per process    | Generated and logged per process while no user exists. Set a random value of at least 32 characters for automation or replicas. Has no effect after setup.                                                                                                                                         |
| `APP_SECRET`                    | yes                   | —                        | ≥ 32 chars. Signs sessions and encrypts stored credentials. **Changing it makes stored bank credentials unreadable** — they have to be entered again.                                                                                                                                              |
| `POSTGRES_PASSWORD`             | yes (Compose)         | —                        | Password of the bundled PostgreSQL                                                                                                                                                                                                                                                                 |
| `BUDGET_BUDGET_IMAGE`           | no (Compose)          | `…/budget-budget:latest` | Image to run; pinned by the updater when it installs a version from a channel                                                                                                                                                                                                                      |
| `PUBLISH`                       | no (Compose)          | `127.0.0.1:3000`         | Host address/port the app is published on                                                                                                                                                                                                                                                          |
| `DOCKER_CONFIG_DIR`             | no (Compose)          | `/root/.docker`          | Host directory with the registry login, for the updater                                                                                                                                                                                                                                            |
| `UPDATE_CHECK_INTERVAL_MINUTES` | no (Compose)          | `60`                     | How often the updater looks for new images (`0` = only on request)                                                                                                                                                                                                                                 |
| `KEEP_BACKUPS`                  | no (Compose)          | `14`                     | Database backups kept by the updater                                                                                                                                                                                                                                                               |
| `UPDATER_PULL`                  | no (Compose)          | `true`                   | `false` for locally built images that aren't in a registry                                                                                                                                                                                                                                         |
| `UPDATER_VERIFY`                | no (Compose)          | `true`                   | `false` turns off the [signature check](#signed-images) of pulled images, for forks and your own builds ([ADR 0025](../adr/0025-signed-images-and-verified-updates.md)); older `compose.yaml` files need the `UPDATER_VERIFY: ${UPDATER_VERIFY:-true}` line added (without it the default applies) |
| `UPDATER_URL`                   | no                    | —                        | Internal URL of the updater; enables updates from the admin page                                                                                                                                                                                                                                   |
| `DATABASE_URL`                  | yes (without Compose) | —                        | PostgreSQL connection string                                                                                                                                                                                                                                                                       |
| `PORT`                          | no                    | `3000`                   | HTTP port inside the container                                                                                                                                                                                                                                                                     |
| `LOG_LEVEL`                     | no                    | `info`                   | `fatal` … `trace`                                                                                                                                                                                                                                                                                  |
| `TZ`                            | no                    | `UTC`                    | Time zone of scheduled bank syncs (e.g. `Europe/Berlin`); older `compose.yaml` files need the `TZ: ${TZ:-UTC}` line added                                                                                                                                                                          |
| `TRUSTED_PROXIES`               | no                    | —                        | Reverse proxies (IPs/CIDRs, comma-separated) whose `X-Forwarded-For` is believed, see [below](#client-ip-and-trusted_proxies); older `compose.yaml` files need the `TRUSTED_PROXIES: ${TRUSTED_PROXIES:-}` line added                                                                              |
| `PASSWORD_BREACH_CHECK`         | no                    | `true`                   | `false` turns off the breached-password check on sign-up and password change ([ADR 0022](../adr/0022-password-rules-and-breach-check.md)); older `compose.yaml` files need the `PASSWORD_BREACH_CHECK: ${PASSWORD_BREACH_CHECK:-true}` line added (without it the default applies)                 |
| `INFLATION_DATA_FETCH`          | no                    | `true`                   | `false` turns off fetching consumer price indexes from the IMF ([details](../integrations/imf.md)); stored values stay in use. Older `compose.yaml` files need the `INFLATION_DATA_FETCH: ${INFLATION_DATA_FETCH:-true}` line added (without it the default applies)                               |

Everything else is configured in the UI.

## Reverse proxy

Terminate TLS and set HSTS at the reverse proxy once HTTPS is permanent. The app leaves
HSTS to the proxy. Limit request bodies there too (for example, nginx `client_max_body_size 1m;`)
so oversized uploads are rejected before proxy buffering. The app caps API and MCP requests at
1 MiB, auth and invitation requests at 64 KiB, and YNAB requests at 16 KiB. YNAB sends only
the token and import settings here and fetches the budget server-side.

The production SPA loads scripts and its service worker from the same origin. Mantine needs
inline styles. Bank logos may also load from Enable Banking. Keep the app's security headers
when proxying responses.

Run behind a TLS-terminating reverse proxy (Caddy, Traefik, nginx) for anything beyond localhost.
`APP_URL` must match the URL users open (scheme, host and port): the server only accepts
state-changing requests (sign-in, saving, deleting — everything but reading) from that origin, as
protection against forged requests from other sites ([ADR 0026](../adr/0026-csrf-protection-by-origin.md)),
and it becomes the Enable Banking redirect URL. With a wrong `APP_URL` the app loads but signing in
and every change fail with "403 forbidden_origin", and the server log says
`rejected a state-changing request that does not come from <APP_URL origin>` with the origin it
saw instead (`docker compose logs app`). Typical causes: `http` vs `https`, a missing or extra
port, a different hostname than the one in the browser's address bar, or a reverse proxy that
changes or drops the `Origin` header. Fix it in `.env` and run `docker compose up -d`. Requests
without browser headers (curl, scripts) are not affected.

### Client IP and `TRUSTED_PROXIES`

The login rate limit (3 sign-in attempts per 10 seconds and IP, the same for the two-factor step)
and the `Psu-Ip-Address` sent to the bank on "Sync now" use the client IP. It is the address of
the TCP connection, never a header the client could set. `X-Forwarded-For` is only believed when
the connection comes from an address in `TRUSTED_PROXIES`; then the app takes the first entry
from the right that is not a trusted proxy itself, so entries a client adds in front are ignored.
Any proxy that appends to `X-Forwarded-For` works (Caddy, Traefik, nginx with
`proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for`).

Which address the app sees depends on how the proxy reaches the container:

| Setup                                                 | The app sees                                          | `TRUSTED_PROXIES`                                                                        |
| ----------------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Proxy container in the same Compose network           | the proxy container's address                         | that network's subnet (`docker network inspect <project>_default`), e.g. `172.18.0.0/16` |
| Proxy on the host, `PUBLISH=127.0.0.1:3000` (default) | the Docker bridge gateway (Docker's userland proxy)   | that gateway, e.g. `172.18.0.1` (same command, `Gateway`)                                |
| Proxy on another machine, `PUBLISH=3000`              | usually the proxy's address (Docker keeps the source) | the proxy's address                                                                      |
| No proxy, `PUBLISH=3000`                              | the client's address                                  | leave empty                                                                              |

Trust only addresses that nobody else can connect from. In particular, with `PUBLISH=3000` don't
trust the bridge gateway: connections Docker forwards through its userland proxy (for example
over IPv6) also arrive from the gateway, and their `X-Forwarded-For` would then be believed. If
you're unsure what the app sees, sign in and look at the sessions table
(`select ip_address from sessions order by created_at desc limit 1;`): without
`TRUSTED_PROXIES` it is the address of the hop in front of the app.

Without `TRUSTED_PROXIES` behind a proxy everything still works, but all users share one rate
limit and the bank sees the proxy's address.

## Health

- `GET /api/health` → `200 {"status":"ok"}` or `503` when the database is
  unreachable.
- The image has a Docker `HEALTHCHECK` on that endpoint.
- Import runs report to Healthchecks if configured — see
  [healthchecks.md](../integrations/healthchecks.md).

## Backups

The updater and `update.sh` back up PostgreSQL before updates. At startup the updater sets
`data/` and `data/backups/` to `0700` and existing SQL archives to `0600`. If permission repair
fails, the updater logs a warning and continues. Correct the ownership and modes manually
in that case. Compose runs the updater as root.
Only the operator should own these paths. The app does not need access.

For scheduled backups run this in Bash as the same operator after the updater has started.
Use a separate directory so update retention never deletes scheduled backups.

```bash
set -euo pipefail
umask 077
mkdir -p data/scheduled
chmod 700 data/scheduled
set -C
docker compose exec -T db pg_dump -U budget -d budget \
  --exclude-table-data=public.sessions --exclude-table-data=public.verifications --exclude-table-data=public.known_devices |
  gzip > "data/scheduled/budget-$(date -u +%Y%m%dT%H%M%SZ).sql.gz"
```

Dumps keep the schema and API token hashes but omit sessions, known devices and pending verifications.
After [restoring](#rolling-back), everyone must sign in again and restart pending verification
flows. A normal update preserves logins. Older dumps can still contain live tokens even after
the permission repair. Replace them with fresh backups and retire old copies when safe.

Encrypt backups **before sending them offsite** with age or an encrypted restic repository.
Gzip only compresses financial data and password hashes. Keep `.env` private (`chmod 600 .env`)
and out of the backup set. Save `APP_SECRET` separately in a password manager and recover it
before starting a restored instance. Without it, bank credentials, TOTP secrets and recovery
codes cannot be decrypted.

## Building the image yourself

```sh
docker build -t budget-budget:local --build-arg APP_VERSION=local .
# in .env: BUDGET_BUDGET_IMAGE=budget-budget:local, UPDATER_PULL=false and UPDATER_VERIFY=false
docker compose up -d
```

[`.github/e2e/update.sh`](../../.github/e2e/update.sh) does exactly that in CI: deploys
`compose.yaml` with one image, updates to a second one through the admin API, then switches to
the Dev channel and updates to a third one, which it pins in `.env`.
