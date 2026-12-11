# 0021 — Two-factor authentication with TOTP

- **Status:** Accepted
- **Date:** 2026-11-16 (verified against better-auth 1.7.22)

## Context

Budget Budget holds the finances of a household, is often reachable from the internet behind a
reverse proxy, and logs in with email + password only ([ADR 0007](0007-authentication-with-better-auth.md)).
A leaked or guessed password is enough to see everything. The owner asked for two-factor
authentication with TOTP (authenticator apps).

## Decision

Use better-auth's **`twoFactor` plugin** (TOTP + backup codes) rather than hand-rolled code.

- **Optional, per user.** Every signed-in user can turn it on for themselves on the new account
  page (`/account`, user menu "Konto & Sicherheit"); nothing is enforced, also not for the instance
  owner. Enforcing it (per instance or per budget) is a possible later step.
- **Schema.** `users.two_factor_enabled` and a `two_factors` table (`secret`, `backup_codes`,
  `verified`, and the plugin's lockout counters), mapped to the plugin's model `twoFactor` in the
  Drizzle adapter schema. The TOTP secret and the backup codes are stored **encrypted** (the
  plugin's default, key derived from `APP_SECRET`). Consequence: like the bank credentials, they
  become unreadable if `APP_SECRET` changes; the recovery CLI below is the way out.
- **Setup.** Password confirmation → `POST /api/auth/two-factor/enable` (creates an unverified
  secret, returns the `otpauth://` URI with issuer "Budget Budget" and ten backup codes) → the UI
  shows a QR code (`qrcode.react`, SVG, rendered client-side) plus the key for manual entry → a code from
  the app is verified (`verify-totp`), which activates it. Only then are the backup codes shown,
  once, with copy and download. An abandoned setup stays unverified and has no effect on login.
- **Login.** After a correct password a user with 2FA gets **no session**: better-auth deletes the
  session it just created and returns `{ twoFactorRedirect: true }` plus a signed, short-lived
  (10 minutes) challenge cookie. The web app then shows the second step (6-digit `PinInput`,
  "Backup-Code verwenden", "Diesem Gerät 30 Tage vertrauen"); `verify-totp` / `verify-backup-code`
  consume the challenge and create the session. `requireSession` only knows real sessions, so a
  half-authenticated browser gets 401 everywhere (tested). A trusted device (signed cookie + a
  `verifications` row, 30 days, refreshed on each sign-in, removed on disable) skips the second
  step.
- **Sign-up and invitations are unaffected**: a new account has no second factor. An existing user
  who signs in from an invitation link passes the same second step (`SignInForm` is shared by the
  login and the invitation page).
- **Management.** Regenerating backup codes and disabling both need the password again (plugin
  behaviour, no passwordless mode). `GET /api/account/security` returns whether 2FA is on and how
  many backup codes are left (never the codes); the UI warns at three or fewer.
- **Brute force.** Three layers, all from better-auth: the rate limiter (3 requests per 10 s on
  every `/two-factor/*` path; always on, keyed by the client IP), five wrong
  codes per challenge (then the challenge is void and the password has to be entered again), and
  an account lockout of 15 minutes after ten consecutive wrong codes. The password step is limited per account
  as well ([ADR 0023](0023-per-account-sign-in-backoff.md)). Codes and secrets are never logged by us.
- **Client IP** (amended for BB-7). Originally the limiter only ran with `NODE_ENV=production`
  and keyed on `X-Forwarded-For` as sent, which a client reaching the app directly could choose:
  a fresh value per request bypassed the limit, and requests without one shared a single bucket.
  Now our middleware (`apps/server/src/lib/client-ip.ts`) resolves the client IP from the socket
  address, believes `X-Forwarded-For` only from `TRUSTED_PROXIES` (rightmost untrusted hop),
  and hands the result to better-auth in a header of its own (`ipAddressHeaders`) after removing
  any client-sent copy. The limiter is on regardless of `NODE_ENV`; tests switch it off.
- **Recovery.** A user who lost the device and the backup codes is recovered by the instance
  admin: `node src/auth/disable-2fa-cli.ts <email>` in the app container (documented in
  [deployment](../operations/deployment.md#lost-two-factor-device)). It removes the secret,
  backup codes and trusted devices and ends all sessions of that user. There is no email-based
  reset (there is no email yet).
- **Not done:** email/SMS one-time codes, WebAuthn/passkeys, enforcement, a list of trusted devices.

## Consequences

- One migration (`0013_two_factor`): a new table and a `users` column with a default, safe for
  existing data; existing users are unaffected until they opt in.
- The plugin's endpoints are public API under `/api/auth/two-factor/*`; their behaviour (error
  codes, the sign-in response shape) follows better-auth, so upgrades need the two-factor tests
  (`apps/server/src/auth/two-factor.test.ts`) to stay green.
- Changing `APP_SECRET` locks out users with 2FA until the admin runs the CLI.
- A future OIDC login ([ADR 0007](0007-authentication-with-better-auth.md)) normally replaces the
  second factor with the identity provider's; the plugin only triggers on email + password sign-in.
