# Development

## Prerequisites

- Node.js ≥ 24 (see `.node-version`)
- pnpm via Corepack: `corepack enable` (version pinned in `package.json` → `packageManager`)
- Docker for the local PostgreSQL (or any PostgreSQL ≥ 16)

## Setup

```sh
pnpm install
cp .env.example .env
pnpm db:up          # PostgreSQL on localhost:5432 (compose.dev.yaml)
pnpm dev            # server on :3000 (auto-restarts), web on http://localhost:5173
```

The Vite dev server proxies `/api` to the server (and sends `Origin: http://localhost:3000`, which
the auth library requires — keep `APP_URL` at that value in development). The first account you
create in a fresh development database becomes the instance owner.

## Commands

| Command                                                         | What it does                                    |
| --------------------------------------------------------------- | ----------------------------------------------- |
| `pnpm dev`                                                      | server + web in watch mode                      |
| `pnpm test`                                                     | all unit tests (Vitest, all workspaces)         |
| `pnpm typecheck`                                                | `tsc` in every workspace                        |
| `pnpm check` / `pnpm fix`                                       | Biome lint + format check / autofix             |
| `pnpm build`                                                    | production build of the web app                 |
| `pnpm --filter @budget-budget/server db:generate --name <name>` | generate a migration from `schema.ts`           |
| `pnpm --filter @budget-budget/server db:migrate`                | apply migrations (also happens on server start) |
| `pnpm db:up` / `pnpm db:down`                                   | start / stop the dev database                   |

CI runs `check`, `typecheck`, `test`, `build`, and an end-to-end deployment test
([`.github/e2e/update.sh`](../.github/e2e/update.sh): `compose.yaml` with image v1, update to v2
via the admin API, then to v3 on the Dev channel) on every push and PR. Every push to `main`
publishes the `edge` image (Dev channel), which the real installation may run, so **`main` is
always deployable**: work on branches, merge when green. Releases for the Stable and Beta channels
are cut separately ([releasing.md](operations/releasing.md)). Give pull requests user-facing
titles and a label (`enhancement`, `bug`, `skip-changelog`), because they become the release notes.

## Conventions

- **TypeScript, erasable syntax only.** The server runs `.ts` directly with Node's type
  stripping: no `enum`, no parameter properties, no `namespace`; relative imports end in `.ts`.
  Use string unions or `as const` objects instead of enums.
- **Money is integer minor units.** Use the helpers in `@budget-budget/core`
  (`parseDecimal`, `formatMoney`). Never `parseFloat` an amount.
- **Domain logic goes into `packages/core`** — pure functions, no I/O, thoroughly tested.
- **Schema changes** go through `schema.ts` → `db:generate`; commit the generated SQL. CI checks
  that a database on `main` or on any release can migrate to the branch's state
  (`apps/updater/scripts/check-migrations.ts`). It fails when a migration on `main` was edited or
  when a new one is older than an existing one: after rebasing onto newer migrations, regenerate
  yours (delete its SQL file and journal entry, `db:generate` again). A real
  installation with real data runs `edge`, so once a migration is on `main` it is **never edited
  or deleted** — fix mistakes with a new migration. Avoid destructive changes (dropping columns
  with data) without a data migration.
- **Tests** live next to the code (`*.test.ts`). External APIs are tested with an injected
  `fetch`; no network in unit tests. Server tests that touch the database use PGlite (PostgreSQL
  in WebAssembly, no Docker) with the real migration files: `createTestDatabase()` and
  `createTestApp()` from `apps/server/src/test/harness.ts`, then call the API through
  `app.request(...)` (`TestClient` keeps a cookie jar). Call `reset()` in `beforeEach`.
- **pg-boss** (`bank/scheduler.ts`) needs a real PostgreSQL and does not run on PGlite, so it is
  a thin wrapper around tested logic (`sync.ts`, `cronFor`) and the harness uses the in-process
  importer. It was not exercised against a live database when written (no Docker in the
  environment); on first use run `pnpm db:up && pnpm dev`, link a connection and check the
  `bank-sync` jobs and schedule in the `pgboss` schema (`select * from pgboss.schedule`).
- **Docs** are updated in the same change as the behaviour they describe. Hard-to-reverse
  decisions get an ADR in `docs/adr/`.
- **UI language**: German first, English second. No hard-coded UI strings: add the key to
  `apps/web/src/i18n/de.ts` (grouped by screen, natural German, not a literal translation), the
  English text to `en.ts` (a missing key is a type error), and use `const { t } = useTranslation()`
  → `t("screen.key")`; use `<Trans>` when a sentence contains markup. Interpolate values
  (`{{count}}`), don't concatenate strings. Format money, dates and months with `useFormat()`
  (`apps/web/src/i18n/format.ts`), never with a hard-coded locale. Parse what users type into
  amount fields with `useFormat().parseMoney` (`evaluateAmount` from `@budget-budget/core`) and
  render every money field with `AmountInput` (`apps/web/src/amount-input.tsx`): the locale's
  decimal separator wins, `12,-` means whole units, and a lone foreign separator such as `12.50`
  in German is rejected as ambiguous (only `1.234` / `1.234.567` count as grouping). Fields also
  accept formulas, see [Amount entry](domain/data-model.md#amount-entry).
