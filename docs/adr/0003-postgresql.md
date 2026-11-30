# 0003 — PostgreSQL as the only datastore

- **Status:** Accepted
- **Date:** 2026-11-13

## Context

Several users edit the same budget, the importer writes concurrently, and we need a job queue for
scheduled imports. Self-hosters prefer few moving parts. SQLite would be the simplest to run, but
concurrent writers, a queue and future reporting queries fit PostgreSQL better.

## Decision

PostgreSQL (≥ 16; Compose ships 18) is the only stateful service. It also backs the job queue
(ADR 0006), so there is no Redis. Access via Drizzle ORM with SQL migrations committed in
`apps/server/drizzle`, applied automatically on startup.

## Consequences

- One extra container compared to SQLite, but a single place for all state and backups.
- Transactions, constraints (`unique (account_id, import_id)` for de-duplication) and
  `ON CONFLICT` keep the importer simple and safe.
