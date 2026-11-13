# 0007 — Authentication with better-auth

- **Status:** Proposed
- **Date:** 2026-11-13

## Context

Several users share budgets (R4). Self-hosters usually want simple local accounts first and
single sign-on via their identity provider (Authelia, Authentik, Pocket ID, Keycloak) later.
Writing session handling by hand is a classic source of security bugs.

## Decision

Use [better-auth](https://www.better-auth.com) with its Drizzle adapter:

- email + password at first; the first user to sign up becomes the instance owner, later sign-ups
  only by invitation,
- generic OIDC as a plugin later,
- database sessions in PostgreSQL, cookie-based, mounted under `/api/auth/*`.

The `users` table already matches better-auth's user model so it can map onto it.

## Consequences

- Session, account and verification tables are added by the auth migration.
- To verify when M1 starts: the current better-auth version's schema and Hono integration.
