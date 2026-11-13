# Architecture

## Overview

```
                  ┌──────────────────────────── Docker container ───────────────────────────┐
 Browser ──HTTP──▶│  Node.js process                                                        │
   (SPA)          │  ┌────────────┐   ┌────────────────┐   ┌──────────────────────────────┐ │
                  │  │ static web │   │ API (Hono)     │   │ Importer (scheduled jobs)    │ │
                  │  │ apps/web   │   │ /api/*         │   │ Enable Banking → transactions│ │
                  │  └────────────┘   └───────┬────────┘   └──────┬───────────────┬───────┘ │
                  └───────────────────────────┼───────────────────┼───────────────┼─────────┘
                                              ▼                   ▼               ▼
                                         PostgreSQL       api.enablebanking.com  Healthchecks
```

Next to it runs the **updater** — the same image with another command — which can update the app
from the admin page ([ADR 0009](adr/0009-updates-via-updater-sidecar.md)).

One image, one app process by default ([ADR 0006](adr/0006-single-process-api-and-importer.md)): it
serves the web app, the JSON API, and runs the import scheduler. PostgreSQL is the only other
service ([ADR 0003](adr/0003-postgresql.md)).

## Repository layout

pnpm workspace, TypeScript everywhere ([ADR 0002](adr/0002-typescript-monorepo.md)).

```
apps/
  server/            API, importer, database
    src/
      main.ts        process entry: config → migrations → HTTP (→ scheduler)
      app.ts         Hono app; `createApi` defines /api routes
      api.ts         type-only export for the web client (Hono RPC)
      config.ts      environment parsing (zod)
      db/            Drizzle schema, client, migrations runner
      integrations/
        enable-banking/   JWT auth, API client, API types
        healthchecks/     ping client
      lib/           cross-cutting helpers (SecretBox for stored credentials)
    drizzle/         generated SQL migrations (committed)
  updater/           sidecar that updates the deployment (Docker CLI + Compose), no dependencies
    src/
      updater.ts     check / update state machine (backup → recreate → health → self-update)
      docker.ts      Docker and Compose commands, project discovery via Compose labels
      server.ts      internal HTTP API, bearer token derived from APP_SECRET
  web/               React SPA (Vite, TanStack Router + Query, Mantine) — ADR 0008
packages/
  core/              pure domain logic shared by server and web: money, months, budgeting math
docs/                you are here
```

### Dependency rules

- `packages/core` has no runtime dependencies and no I/O. Budgeting rules live here so they can be
  tested exhaustively and reused by the web app (e.g. optimistic updates).
- `apps/web` talks to the server only via HTTP. It imports the server's **types** (`Api`) for a
  typed client, never runtime code.
- The server only talks to the updater over HTTP (`system/updater-client.ts`) and imports its
  types and token derivation; it never touches Docker.
- Integrations (`integrations/*`) know nothing about the database. The importer orchestrates:
  load connection → call Enable Banking → map → write transactions → ping Healthchecks.

## Runtime

- **No server build step.** Node ≥ 24 runs the TypeScript sources directly via type stripping.
  This requires erasable-only syntax (no `enum`, no parameter properties, no namespaces) and
  explicit `.ts` import extensions; `tsconfig.base.json` enforces both.
- **Migrations** run automatically on startup (`drizzle-orm` migrator, SQL files in
  `apps/server/drizzle`). Generate new ones with `pnpm --filter @budget-budget/server db:generate`.
- **Web app**: built by Vite into `apps/web/dist` and served by the server when `WEB_DIST` is set
  (always in the Docker image). Unknown `/api/*` paths return 404 JSON; all other paths fall back
  to `index.html` for client-side routing.
- **Configuration**: environment only for infrastructure (`APP_URL`, `DATABASE_URL`,
  `APP_SECRET`, …, see `.env.example`). Everything else — bank credentials, connections,
  schedules, Healthchecks URLs — is stored in the database and edited in the UI.
- **Secrets at rest**: credentials we must store (the Enable Banking private key) are encrypted
  with AES-256-GCM using a key derived from `APP_SECRET` (`lib/secret-box.ts`).

## Planned pieces

| Piece          | Plan                                                                         | Reference                                                            |
| -------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Authentication | better-auth: email + password, later OIDC (Authelia, Authentik, Pocket ID …) | [ADR 0007](adr/0007-authentication-with-better-auth.md)              |
| Job scheduling | pg-boss (PostgreSQL-backed queue + cron), so no Redis is needed              | [ADR 0006](adr/0006-single-process-api-and-importer.md)              |
| Authorization  | every API route resolves the budget and checks `budget_members.role`         | [data-model.md](domain/data-model.md#users-and-sharing)              |
| Notifications  | in-app first (banner for expiring bank access); email/push later             | [enable-banking.md](integrations/enable-banking.md#re-authorization) |
