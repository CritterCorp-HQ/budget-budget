# 0035 — Require a setup token for the first account

- **Status:** Accepted
- **Date:** 2026-12-17

## Context

A scanner can discover a new installation before the operator opens it. The public setup
status remains useful for routing, so the first account requires proof of operator access.

## Decision

On an empty database each server generates a 256-bit in-memory secret and prints it once
to its startup log.

The user creation hook compares fixed-length SHA-256 digests in constant time only while
the users table is empty. The unique owner index resolves concurrent attempts. Once a user
exists only invitations allow registration, even on other processes with old tokens.

## Consequences

Restrict log access until setup completes. Restarting rotates that process's secret.
Operators can supply a random `SETUP_TOKEN` for automation or replicas, which avoids
logging the secret and keeps it stable across restarts.
