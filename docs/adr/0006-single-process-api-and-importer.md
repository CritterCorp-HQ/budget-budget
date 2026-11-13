# 0006 — API and importer in one process, jobs via pg-boss

- **Status:** Proposed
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
- To be confirmed when M2 starts: pg-boss version and API, schedule granularity per connection.
