# 0019 — Updates only with a valid migration path, rollback if the database is unchanged

- **Status:** Accepted
- **Date:** 2026-11-16

## Context

The app migrates the database on start with Drizzle's migrator. That migrator only reads the
newest row of `drizzle.__drizzle_migrations` and runs every journal entry whose timestamp
(`when`) is newer, all in one transaction. It never compares hashes. So it **silently** skips:

- a migration that was edited after it had been applied,
- a new migration whose timestamp is older than the newest applied one (generated on a branch,
  merged after a newer one),
- and it doesn't notice an older version (or a build from another branch) whose journal lacks
  migrations the database already has.

Each of these leaves a database that doesn't match the code, with real data. Release channels
([ADR 0018](0018-release-channels.md)) make switching between versions more common.

## Decision

- A pure check (`apps/updater/src/migrations.ts`) compares the applied migrations with a
  version's journal and SQL hashes. There is a valid path only if every applied migration exists
  in the new version with the same hash, every pending one is newer than the newest applied
  one, and the journal is in order.
- **CI** runs the check (`apps/updater/scripts/check-migrations.ts`) from the pull request's
  base, from the previous commit on `main`, and from every release tag, so such a migration
  never reaches `main` or a release.
- **The updater** runs the check against the real database before every update. It reads the
  new image's migrations by running a small script inside it, which works for every version, and
  the applied ones with `psql`. Without a valid path the update doesn't start, and the System page
  shows why. The check runs on every update search as well.
- **Rollback**: if the new version doesn't become healthy, the updater compares the applied
  migrations with those from before. If they are unchanged (a failing migration rolls back its
  transaction), it restores `.env` and starts the previous image again. If migrations went
  through, it doesn't roll back, because the old code must not run on the newer schema, and the
  backup taken before the update is the way back.

## Consequences

- A broken migration history stops updates instead of corrupting data. Fixing it is a code change,
  for example regenerating the migration with a newer timestamp.
- The update check starts a short-lived container of the new image and runs `psql` in the
  database container. Both are cheap and happen only when an update is available.
- An update that fails after its migrations succeeded still needs a manual restore from the
  backup.
