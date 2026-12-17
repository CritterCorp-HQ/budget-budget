# 0023 — Per-account backoff for wrong passwords

- **Status:** Superseded by [ADR 0034](0034-known-device-backoff.md)
- **Date:** 2026-11-18 (verified against better-auth 1.7.22)

## Context

Wrong passwords were only limited per client IP (3 per 10 s). An attacker with many IPs could try
passwords against one known email without limit. The second factor already locks an account
([ADR 0021](0021-two-factor-authentication-with-totp.md)); the password step did not.

## Decision

- **Counter in the database** (`sign_in_attempts`, migration `0017`), keyed by the lower-cased
  email, so it survives restarts and is independent of the IP. The key is _not_ a foreign key:
  emails without an account are counted the same way, so a response never reveals whether an
  account exists.
- **Counted before the password is checked**, in the better-auth `before` hook on
  `/sign-in/email` (`auth/sign-in-lockout.ts`): one atomic upsert, so parallel guesses can't slip
  past the counter. A `after` hook clears the row on a correct password (also when a second factor
  is still pending — that has its own lock).
- **Backoff, not a hard lock.** The first four attempts are free; from the fifth on the account is
  blocked for 30 s, doubling per further attempt up to 15 min. While blocked, even the correct
  password is refused (HTTP 429, code `SIGN_IN_LOCKED`, `retryAfterSeconds`), otherwise guesses
  during the lock would still be an oracle. Failures are forgotten after an hour without attempts.
- **Per account only, not per account+IP.** A per-IP part would let a botnet multiply its
  guesses. The price: anyone who knows an email can keep that user out of signing in for up to
  15 min at a time (a nuisance, not a takeover). The 15 min cap and the decay keep it bounded; the
  per-IP limiter still applies on top.
- **UI:** German message with the waiting time in minutes.
- **Recovery:** `node src/auth/clear-sign-in-lock-cli.ts <email>` in the app container.

## Consequences

- Distributed guessing against one account is capped at ~5 attempts, then at most one per 15 min.
- A legitimate user can be temporarily locked out by someone else's wrong guesses (see above).
- Every sign-in costs one extra database write.
