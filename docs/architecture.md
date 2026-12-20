# Architecture

## Overview

```
                  ┌──────────────── Docker container ────────────────┐
 Browser ──HTTP──▶│  Node.js process                                 │
   (SPA)          │  ┌────────────┐   ┌────────────────────────────┐ │
                  │  │ static web │   │ API (Hono)                 │ │
                  │  │ apps/web   │   │ /api/*                     │ │
                  │  └────────────┘   └─────────────┬──────────────┘ │
                  └─────────────────────────────────┼────────────────┘
                                                    ▼
                                               PostgreSQL
```

Next to it runs the **updater** — the same image with another command — which can update the app
from the admin page ([ADR 0009](adr/0009-updates-via-updater-sidecar.md)). Images are signed by CI,
and the updater refuses and never runs one that isn't
([ADR 0025](adr/0025-signed-images-and-verified-updates.md)).

One image, one app process: it serves the web app and the JSON API. PostgreSQL is the only other
service ([ADR 0003](adr/0003-postgresql.md)).

## Background jobs

In `apps/server/src/main.ts`, call `await jobs.register(area, setup, inProcess)` for each
independent group of jobs. The runner starts pg-boss lazily in the app process, using the
same PostgreSQL database (its own `pgboss` schema). Each group has its own connection pool.
In `setup(boss)`, call `await boss.createQueue(name, options)`, `await boss.work(name, handler)`
and optionally `await boss.schedule(name, cron)`. Return the small API the routes need.
Register consumers first so shutdown drains producers first.

If startup fails, the runner stops that group and calls `inProcess(true, onStop)`.
Return the same API and register timer cleanup with `onStop`. With `BACKGROUND_JOBS=false`
(the demo), `inProcess(false, onStop)` handles explicit requests only, without timers.
Tests can inject that API via `createTestApp(db, { deps })` or `createWorld(database, { deps })`.

For timestamps in the UI, `useFormat().relative(value, now)` formats the distance in the
current language. The optional reference time is in milliseconds.

## Repository layout

pnpm workspace, TypeScript everywhere ([ADR 0002](adr/0002-typescript-monorepo.md)).

```
apps/
  server/            API, database
    src/
      main.ts        process entry: config → migrations → HTTP
      app.ts         Hono app; `createApi` defines /api routes
      api.ts         type-only export for the web client (Hono RPC)
      config.ts      environment parsing (zod)
      auth/          better-auth setup (sign-up rules), session/role middleware, invitations,
                     sessions.ts (lifetime, own sessions), user-admin.ts (disable/delete users)
      workspaces/    /api/workspaces: workspaces, members, invitations
      system/        client for the updater's API (System page)
      demo/          `pnpm demo`: per-worktree PostgreSQL, demo data set, seed through the API
      db/            Drizzle schema, client, migrations runner
      test/          test harness: real app + real migrations on PGlite
      lib/           cross-cutting helpers: CSRF guard, client IP, SecretBox for stored
                     credentials, validation
      <area>/        the app's domain: one directory per area with routes.ts (+ tests)
    drizzle/         generated SQL migrations (committed)
  updater/           sidecar that updates the deployment (Docker CLI + Compose), no dependencies
    src/
      updater.ts     check / update state machine (backup → recreate → health → self-update)
      docker.ts      Docker and Compose commands, project discovery via Compose labels
      verify.ts      signature policy and the cosign verifier (also run by CI after signing)
      server.ts      internal HTTP API, bearer token derived from APP_SECRET
  web/               React SPA (Vite, TanStack Router + Query, Mantine) — ADR 0008
packages/
  core/              pure domain logic shared by server and web (no I/O)
docs/                you are here
```

### Dependency rules

- `packages/core` has no runtime dependencies and no I/O. Domain rules live here so they can be
  tested exhaustively and reused by the web app (e.g. optimistic updates).
- `apps/web` talks to the server only via HTTP. It imports the server's **types** (`Api`) for a
  typed client, never runtime code.
- The updater runs nothing from a pulled image before `verify.ts` has accepted its digest
  (`Updater.#verifySignature`); the verifier is injected and faked in tests.
- The server only talks to the updater over HTTP (`system/updater-client.ts`) and imports its
  types and token derivation; it never touches Docker.
- Integrations (`integrations/*`, one directory per external service) take an injected `fetch`
  and know nothing about the database; routes or jobs orchestrate them.

## Runtime

- **No server build step.** Node ≥ 24 runs the TypeScript sources directly via type stripping.
  This requires erasable-only syntax (no `enum`, no parameter properties, no namespaces) and
  explicit `.ts` import extensions; `tsconfig.base.json` enforces both.
- **Migrations** run automatically on startup (`drizzle-orm` migrator, SQL files in
  `apps/server/drizzle`). Generate new ones with `pnpm --filter @app-template/server db:generate`.
- **Web app**: built by Vite into `apps/web/dist` and served by the server when `WEB_DIST` is set
  (always in the Docker image). Unknown `/api/*` paths return 404 JSON; all other paths fall back
  to `index.html` for client-side routing.
- **Configuration**: environment only for infrastructure (`APP_URL`, `DATABASE_URL`,
  `APP_SECRET`, …, see `.env.example`). Everything else — credentials for external services,
  schedules, monitoring URLs — is stored in the database and edited in the UI.
- **Secrets at rest**: credentials we must store (API keys of external services) are encrypted
  with AES-256-GCM using a key derived from `APP_SECRET` (`lib/secret-box.ts`), as are the TOTP
  secrets.

## Authentication and authorization

From the template ([ADR 0007](adr/0007-authentication-with-better-auth.md)):

- **Authentication**: better-auth (email + password, optional TOTP second factor, cookie sessions
  in PostgreSQL) under
  `/api/auth/*`. The first account becomes the instance owner; afterwards sign-up needs an
  invitation. OIDC (Authelia, Authentik, Pocket ID …) is planned.
- **Two-factor authentication** (optional per user, [ADR 0021](adr/0021-two-factor-authentication-with-totp.md)):
  better-auth's `twoFactor` plugin (TOTP + backup codes). After the password, a user with 2FA gets
  no session until the code is verified, so `requireSession` never sees a half-authenticated
  request. Users manage it on `/account`; the admin recovers lost devices with
  `src/auth/disable-2fa-cli.ts`.
- **Sign-in backoff** ([ADR 0034](adr/0034-known-device-backoff.md)): wrong passwords are
  counted per email in `sign_in_attempts` for unknown browsers, regardless of IP.
  Recognized browsers use independent counters in `known_devices` with the same 30 s … 15 min delay.
- **Passwords** ([ADR 0022](adr/0022-password-rules-and-breach-check.md)): at least 12 characters
  (`MIN_PASSWORD_LENGTH` in `packages/core`) and not in Have I Been Pwned, enforced server-side on
  sign-up and `/change-password` in a better-auth `before` hook. Users change their password on
  `/account`, which signs out their other sessions.
- **Profile fields** (`auth/auth.ts`): better-auth's own `/sign-up/email` (first account and
  invitations) and `/update-user` accept a name only as `normalizeUserName` (`packages/core`)
  allows it (trimmed, at most 100 characters, no control characters or bidi overrides;
  `400 INVALID_NAME`), and no `image`, since nothing shows one. An app that adds avatars sets them
  through its own route.
- **Sessions and user management** ([ADR 0024](adr/0024-sessions-and-user-management.md)):
  users list and end their own sessions (`/api/account/sessions`, ids are opaque, tokens never
  leave the server); sessions idle out after 7 days and die at the latest 30 days after sign-in.
  The instance owner lists, disables, re-enables and deletes users (`/api/admin/users`). A
  disabled account (`users.disabled_at`) can't sign in on any path and `requireSession` rejects
  its sessions on the next request (the state is read from the database every time).
- **CSRF protection** ([ADR 0026](adr/0026-csrf-protection-by-origin.md), `lib/csrf.ts`):
  `SameSite=Lax` does not stop a request from a sibling subdomain (same site, other origin), so
  every request under `/api/*` except `GET`/`HEAD`/`OPTIONS` — better-auth's `/api/auth/*` and
  paths that don't exist included — passes one middleware first. `Origin`, if sent, must be exactly
  the origin of `APP_URL` (`Origin: null` and sibling subdomains are refused); `Sec-Fetch-Site`, if
  sent, must be `same-origin`; without both, a foreign `Referer` is refused. A request with none
  of these headers is accepted: browsers always send `Origin` on such requests, so it comes from
  curl, a script or a server (the e2e scripts, the updater flow), which holds no victim's cookie.
  A declared `Content-Type` must be `application/json`, and a body needs it, so a plain `<form>`
  (which sends a form content type even when empty) never reaches a route. Rejections answer 403
  `forbidden_origin` and are logged once per distinct origin. **`APP_URL` must be exactly the
  address users open**: with a wrong one every write fails (reads still work). `GET` is unchecked
  (an OAuth-style redirect back to the app is a cross-site GET; it must carry a secret `state`).
  Anything new that must accept cross-origin or non-JSON requests (an upload, a webhook) needs an
  explicit, reasoned exception in that middleware.
- **Request bodies and response headers** (`createApp` in `app.ts`): every body under `/api/*` is
  bounded before anything parses it (1 MiB; 64 KiB for the public `/api/auth/*` and
  `/api/invitations/*`), answered with `413 payload_too_large`. A route that needs more (an
  upload) registers its own larger limit before the general one. Every response, API and static
  web app, carries `secureHeaders`: a CSP with `default-src 'self'` and `frame-ancestors 'none'`,
  `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: same-origin` and a Permissions-Policy
  denying camera, microphone and geolocation; an app that needs one of them, or external images,
  widens exactly that entry. `/api/health` tells anonymous callers only the status; the version
  is on the owner's System page.
- **Every `/api/*` route needs a session**, except `/api/health`, `/api/auth/*`, `/api/setup` (is
  first-run setup pending?) and the public half of the invitation flow
  (`/api/invitations/:token`, `…/sign-up`). `/api/admin/*` additionally needs the **instance
  owner**.
- **Outgoing requests to user-supplied URLs** must not reach the local network unless the
  instance owner allowed it, checked when connecting, not before. Budget Budget's Healthchecks
  integration (`integrations/healthchecks/network-guard.ts` there) is the reference
  implementation to take over when an app needs one.
- **Workspace routes** (`/api/workspaces/:workspaceId/...`) use `requireWorkspaceRole(minimum)`
  from `auth/middleware.ts`: it resolves the workspace, checks `workspace_members.role` (`viewer` <
  `editor` < `owner`), answers 404 to non-members (indistinguishable from a missing workspace) and
  403 to members whose role is too low, and exposes `c.get("workspace")` and `c.get("role")`. All
  domain data goes through it and is scoped by that workspace id, and every id the client sends
  is checked against it ([ADR 0027](adr/0027-workspace-as-isolation-boundary.md)).
- **Tests** exercise the real app through `app.request(...)` against PGlite with the real
  migrations (`src/test/harness.ts`), so SQL, constraints and the auth flow are covered without
  Docker.
