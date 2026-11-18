# Budget Budget

Self-hosted zero-based envelope budgeting app with free bank import via Enable Banking.
Start with `docs/vision.md` (hard requirements R1–R7) and `docs/architecture.md`.

## Commands

- `pnpm test` · `pnpm typecheck` · `pnpm check` (Biome; `pnpm fix` to autofix) — run all three before finishing a change
- `pnpm dev` — server :3000 + web :5173 (needs `pnpm db:up` and `.env`)
- `pnpm --filter @budget-budget/server db:generate --name <name>` after editing `apps/server/src/db/schema.ts`

pnpm comes via Corepack (`corepack pnpm …` if the global pnpm is a different version).

## Workflow

- Development happens from GitHub issues only (English, labelled `type:`/`topic:`/`priority:`), never
  from an ad-hoc prompt: if there is no issue for a request, create one first. Branch per issue,
  PR with `Closes #<n>`, labels copied from the issue. Details: `docs/development.md#workflow`.
- There is no roadmap file; planned work is the issue list (`gh issue list`).

## Rules

- The server runs `.ts` directly via Node type stripping: erasable syntax only (no `enum`,
  parameter properties, `namespace`), relative imports end in `.ts`.
- Money is integer minor units (`@budget-budget/core`: `parseDecimal`, `formatMoney`). Never floats.
- Pure domain logic goes into `packages/core`; integrations take an injected `fetch` and are tested without network.
- Infrastructure config via env; everything user-facing (bank credentials, schedules, Healthchecks URLs) via UI + database.
- Update the docs in `docs/` together with behaviour changes; hard-to-reverse decisions get an ADR (`docs/adr/`).
- Docs and code in English; UI German first.
- `main` is deployed (image `edge`) to a real installation with real data: work on branches, merge
  only when CI (incl. the e2e update test) is green, never edit a migration that is on `main`.
