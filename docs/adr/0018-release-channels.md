# 0018 — Releases and update channels

- **Status:** Accepted
- **Date:** 2026-11-16

## Context

Every commit on `main` was published as `edge`, and the one real installation ran that. The
owner wants to batch changes into releases and test pre-releases (beta), and still be able to
follow `main` directly. On the System page they pick a channel once (Stable, Beta or Dev), see
an indicator when an update is available, and read the release notes of everything between
their version and the new one before they update.

The repository and images are private, so the app can't read releases from the GitHub API
without another token. Migrations only go forward ([ADR 0009](0009-updates-via-updater-sidecar.md)),
so going back to an older version breaks the database.

## Decision

- **Releases are cut by hand** with the `Release` workflow (Actions → Run workflow: patch,
  minor or major, and whether it is a beta). It computes the version from the git tags (semver,
  `v1.2.0`, `v1.3.0-beta.1`, bump relative to the latest stable release). It drafts a GitHub
  release with notes that GitHub generates from the merged pull requests. Notes are grouped by
  label (`.github/release.yml`), and a stable release lists everything since the previous stable
  one. The workflow then runs CI for that commit, which pushes the images, and finally publishes
  the release. `main` keeps publishing `edge` on every merge.
- **Channels are moving image tags**: Stable = `latest`, Beta = `beta` (moves with pre-releases
  _and_ stable releases), Dev = `edge`. In addition, every build gets a tag that pins it:
  `1.2.0`, `1.3.0-beta.1` or `sha-<commit>`.
- **Release notes and history are baked into the image.** CI writes
  `/app/release/release-info.json` with the first-parent history of `main`, every published
  release with its notes, and the tag that pins the build. To check for updates, the updater
  pulls the channel's tag anyway, so it reads the file from that image. It then lists the
  releases (and commits) between the running build and the new one. It needs no token and makes
  no runtime calls to GitHub. Notes edited on GitHub afterwards show up with the next image.
- **No downgrades.** If the channel's image is an ancestor of the running build (for example
  after switching from Dev to Stable), the updater offers nothing and says it waits for the
  channel to catch up.
- **The updater pins the installed version in `.env`** (`BUDGET_BUDGET_IMAGE=…:1.2.0`), so
  `.env` stays the single source of truth. This keeps `docker compose up -d`, `update.sh` and
  rolling back safe: they never move to a different version on their own. To make this possible,
  the project directory is mounted writable into the updater.
- **The channel is stored in the updater's state file** (`data/updater-state.json`), next to
  its last update and log, and not in the app database. The updater runs the hourly check on its
  own and has no database access. Until a channel is chosen, the updater derives it from the
  image tag (`edge` → Dev). With a pinned or unknown tag, the updater follows that tag as before.

## Consequences

- Cutting a release is one click. Release notes are only as good as the pull request titles and
  labels (`enhancement`, `bug`; `skip-changelog` and `documentation` are left out).
- Existing installations have to change one line in their `compose.yaml` once (`.:/project:ro`
  → `.:/project`) before they can switch channels. Until then the page explains how, and
  updates work as before.
- `update.sh` (and a cron job running it) no longer moves to newer versions once a version is
  pinned. It only re-applies the pinned image and updates PostgreSQL within its major version.
- The updater can write `compose.yaml` and `.env`. That changes nothing about its privileges: it
  already has the Docker socket, which is root on the host.
- Release notes are English (PR titles), while the UI is German first.
