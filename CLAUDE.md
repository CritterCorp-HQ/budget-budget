# Budget Budget

Self-hosted zero-based envelope budgeting app with free bank import via Enable Banking.
Start with `docs/vision.md` (hard requirements R1–R7) and `docs/architecture.md`.

## Commands

- `pnpm test` · `pnpm typecheck` · `pnpm check` (Biome; `pnpm fix` to autofix) — run all three before finishing a change
- `pnpm dev` — server :3000 + web :5173 (needs `pnpm db:up` and `.env`)
- `pnpm demo` — complete instance with demo data per worktree, no Docker (`--reset` reseeds);
  for UI work and screenshots see `docs/agents/ui-review.md`
- `pnpm --filter @budget-budget/server db:generate --name <name>` after editing `apps/server/src/db/schema.ts`

pnpm comes via Corepack (`corepack pnpm …` if the global pnpm is a different version).

## Workflow

- Planned and larger work lives in GitHub issues (English, labelled `type:`/`topic:`/`priority:`);
  a request that can be done right away needs no issue, a pull request alone is enough. Branch per
  change, the PR description explains what and why (`Closes #<n>` if there is an issue, labels
  copied from it, otherwise `type:` label or `skip-changelog`). Details: `docs/development.md#workflow`.
- Features are refined before implementation (label `status: refined` = has been refined; no label =
  not refined). If asked to implement a feature without it, point that out first; skipping
  refinement must be a deliberate decision. See `docs/development.md#refinement`.
- Merging, default decisions and parallel agent work: `docs/development.md#working-with-agents`.
- There is no roadmap file; planned work is the issue list (`gh issue list`).

## Rules

- The server runs `.ts` directly via Node type stripping: erasable syntax only (no `enum`,
  parameter properties, `namespace`), relative imports end in `.ts`.
- Money is integer minor units (`@budget-budget/core`: `parseDecimal`, `formatMoney`). Never floats.
- Pure domain logic goes into `packages/core`; integrations take an injected `fetch` and are tested without network.
- Infrastructure config via env; everything user-facing (bank credentials, schedules, Healthchecks URLs) via UI + database.
- Update the docs in `docs/` together with behaviour changes; hard-to-reverse decisions get an ADR (`docs/adr/`).
- Docs and code in English; UI German first.
- Primary project color is green (theme + logo); every app of the suite has its own primary color, kept consistent suite-wide.
- `main` is deployed (image `edge`) to a real installation with real data: work on branches, merge
  only when CI (incl. the e2e update test) is green, never edit a migration that is on `main`.

## Agent skills

### Issue tracker

Issues live in GitHub Issues (`Frdnspnzr/budget-budget`, via `gh`); labels follow the `type:`/`topic:`/`priority:` scheme above. See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
