# 0006 — API and importer in one process, jobs via pg-boss

- **Status:** Accepted
- **Date:** 2026-11-13

## Context

Imports run on a schedule per bank connection, need retries, must not run twice at the same time
for one connection, and must survive restarts. Self-hosters want one container.

## Decision

- One image and, by default, one process that serves the API and runs the import scheduler.
- Jobs and schedules live in PostgreSQL via [pg-boss](https://github.com/timgit/pg-boss)
  (cron schedules, retries with backoff, singleton keys per connection). No Redis.
- A later `WORKER_ENABLED=false` flag lets you run API and worker as separate containers from the
  same image, if ever needed.

## Consequences

- Deployment stays `docker compose up`.
- An import can't take down request handling only as long as it's I/O-bound — which it is.
- pg-boss 12.38.2 (Node ≥ 22.12, PostgreSQL ≥ 13). It creates and migrates its own `pgboss`
  schema on start. One queue `bank-sync` with policy `short` (at most one waiting job per
  connection, keyed by `singletonKey` = connection id), one pg-boss schedule per connection
  (`key` = connection id) in the container's time zone, concurrency 1, three retries with
  exponential backoff (1 min up to 1 h) for transient errors only. `sync.ts` additionally refuses
  to run one connection twice in the same process.
- Code: `apps/server/src/bank/scheduler.ts`; routes depend only on the `Importer` interface
  (`importer.ts`), so tests run syncs in-process without pg-boss.
