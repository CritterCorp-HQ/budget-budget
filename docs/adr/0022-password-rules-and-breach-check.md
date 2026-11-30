# 0022 — Password rules and breached-password check

- **Status:** Accepted
- **Date:** 2026-11-18 (verified against better-auth 1.7.22)

## Context

Login is often reachable from the internet and there is no password reset
([ADR 0007](0007-authentication-with-better-auth.md)). The only rule was eight characters, and
users could not change their password in the UI, so a leaked password stayed valid forever.

## Decision

- **Minimum length 12** (`MIN_PASSWORD_LENGTH` in `packages/core`, used by server and web). It is
  better-auth's `minPasswordLength`, so sign-up, invitation sign-up and password change all enforce
  it. Existing shorter passwords keep working until they are changed.
- **Breached passwords are rejected** on sign-up and `/change-password`, in a better-auth `before`
  hook (`auth/auth.ts`) that calls Have I Been Pwned's range API (`auth/pwned-passwords.ts`). Only
  the first five hex characters of the password's SHA-1 are sent (k-anonymity, `Add-Padding`); the
  suffix is matched locally. The error code is `PASSWORD_COMPROMISED`, shown in German in the UI.
- **Own implementation instead of better-auth's `haveIBeenPwned` plugin**, because the plugin uses
  a global fetch (not testable without network, against our injected-`fetch` rule) and **fails
  closed** with a 500 when the service is down. Ours **fails open** (timeout 3 s, any error or
  non-2xx → accepted, logged as a warning): an outage of a third party must not block signing up
  or changing a password.
- **On by default, off via env.** It is an outgoing call to a third party, but only a hash prefix
  leaves the server. `PASSWORD_BREACH_CHECK=false` disables it for installations that must not make
  the call; it is infrastructure (network policy), so env rather than a UI setting.
- **Password change** is in "Konto & Sicherheit": current + new password, sent with
  `revokeOtherSessions: true` so other devices are signed out and a change locks an attacker out.
  The current session stays.

## Consequences

- No hint on login for existing weak passwords (not built).
- A breached-password check can't catch passwords that are weak but not (yet) in a breach.
- Account lockout and per-IP rate limits are separate measures (issues #58, #60).
