# 0027 — Personal API tokens: per user, per budget, read or write

- **Status:** Accepted
- **Date:** 2026-12-11
- **Work item:** BB-20 (enables BB-1, the MCP endpoint)

## Context

Everything under `/api/*` needs a better-auth cookie session. Scripts, an MCP client (BB-1) and a
later built-in assistant have no way to authenticate without faking a browser login (password,
2FA, cookie jar). The decisions here are hard to reverse: they fix the public API surface that
clients get built against.

## Decision

- **Per user, scoped to budgets.** A token belongs to one user and lists the budgets it may
  reach (at least one, all of which the user is a member of at creation). It never exceeds the
  user: `requireBudgetRole` still resolves the user's membership and role on every request, so a
  `viewer` with a `write` token is still a viewer, and a membership that ends takes the access
  with it (no cleanup needed, the join fails; the budget disappears from the token's listing).
- **Scopes `read` and `write`**, chosen per token, `read` by default. `read` is refused on every
  method but `GET`/`HEAD` (403 `insufficient_scope`). Routes must therefore keep `GET` free of
  side effects, which they already have to for CSRF reasons (ADR 0026).
- **Storage.** `bb_` + 32 random bytes (base64url). Only the SHA-256 is stored (the token has
  256 bits of entropy, so no stretching is needed and lookup is a unique-index hit); the plain
  token is returned once in the response of `POST /api/account/tokens`. The `bb_` prefix lets
  secret scanners recognise it; the first 6 characters after it (`prefix`) are stored and shown
  to tell tokens apart.
- **Lifecycle.** Optional expiry (`expiresInDays`), `last_used_at` (written at most once a
  minute), revocation (`revoked_at`, kept for the record, hidden from the list). Deleting the
  user or the budget cascades; disabling the account (ADR 0024) makes its tokens fail at once.
  Everything is read from the database on every request.
- **Separation from sessions.** Tokens are accepted only where a route opts in with
  `requireAccess`: the budget-scoped data routes (categories, months, targets, reports,
  accounts, transactions, tags, scheduled transactions, rules) and reading `GET /api/budgets`
  and `GET /api/budgets/:id`. Cookie-only (`requireSession`, which answers 403
  `token_not_allowed` to any request with an `Authorization` header) are: `/api/auth/*`, `/api/me`,
  `/api/account/*` (so a token cannot mint or list tokens), `/api/admin/*`, members and
  invitations, creating/renaming/deleting budgets, bank credentials and connections, bank sync
  and the YNAB import. New routes are cookie-only until someone opts them in. A request with a
  bearer header **never falls back to the cookie**: a bad token is 401 even if a valid cookie is
  sent along.
- **CSRF (ADR 0026) is unchanged and still applies.** Token requests carry no cookie, so there is
  nothing to forge, and scripts send no `Origin` (allowed by rule 4); a browser page that tries
  gets refused by the origin rules, and it could not read the token anyway.

## Consequences

- MCP and scripts can be built on `Authorization: Bearer bb_…` without touching sessions or 2FA.
- A leaked token is limited to its budgets, its scope and the user's role, and can be revoked in
  the UI (`/account`). There is no per-route scope finer than read/write; a `write` token may do
  everything an editor/owner may on the opt-in routes.
- Opting a route into tokens is a deliberate act (`requireAccess` instead of `requireSession`).
  Bank credentials and sharing stay out on purpose: they would turn a leaked token into a leaked
  bank connection or a new member.
- Not covered: per-token rate limits, IP restrictions, OAuth for remote connectors (the app is
  generally not reachable from the internet, see BB-1).
