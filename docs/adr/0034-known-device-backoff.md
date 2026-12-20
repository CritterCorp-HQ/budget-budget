# 0034 — Independent password backoff for known devices

- **Status:** Accepted
- **Date:** 2026-12-17
- **Supersedes:** [ADR 0023](0023-per-account-sign-in-backoff.md)

## Context

An attacker who knows an email can renew the account lock indefinitely. Splitting the limit
by IP would allow distributed guessing.

## Decision

Keep the atomic email counter from ADR 0023 for every unknown browser, including unknown
emails and invalid, expired or mismatched cookies. Keep the existing IP limiter on top.
After a completed sign-in, rotate a 256-bit random cookie for 90 days (HttpOnly, SameSite=Lax,
Secure on HTTPS via Better Auth). Run after the TOTP plugin so a pending challenge issues
nothing. This cookie never replaces a password or a second factor.

Store only the SHA-256 digest in `known_devices` (migration `known_devices`), bound to the user and
issuing session ID. A matching browser uses its own row locked before password verification.
Both counters allow five attempts before a 30-second delay, doubling to 15 minutes and
forgetting failures after an hour. A correct password resets only the counter used, even
if a second factor is pending. The operator clear-lock command resets both kinds.

## Consequences

Recognition survives local logout and session expiry. Remote session revocation forgets
the corresponding device, and revoking other sessions also forgets signed-out devices.
Password changes, account disablement, deletion and operator 2FA reset invalidate recognition.
Expired records are pruned on the next completed sign-in for that user.

A copied cookie shares its device's guessing budget and can lock that device. A new browser,
a browser that cleared cookies or one that switched accounts still depends on the shared
limit. A shared IP can still hit the independent IP limiter.
