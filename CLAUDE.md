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

- Planned and larger work lives in Leeroy as work items (English; type, priority, topic labels;
  see "Issue tracker" below); a request that can be done right away needs no work item, a pull
  request alone is enough. Branch per change, the PR title ends with the identifier (`… (BB-42)`),
  the description explains what and why, the PR gets the `type:` label matching the work item's
  type (or `skip-changelog`). After merging, set the work item to its completed status: nothing
  closes it automatically. Details: `docs/development.md#workflow`.
- Features are refined before implementation (status `Backlog` = needs refinement, `Ready` =
  refined). If asked to implement a feature still in `Backlog`, point that out first; skipping
  refinement must be a deliberate decision. See `docs/development.md#refinement`.
- Merging, default decisions and parallel agent work: `docs/development.md#working-with-agents`.
- There is no roadmap file; planned work is the area's open work items (`find_work_items`).

## Rules

- Budget Budget is a clone of the app template (remote `template`, history merged): platform code
  (auth, sessions, workspaces, updater, CI, release) comes from there with `git merge template/main`,
  and a platform fix goes to the template first. A pull request that contains a template merge is
  merged with a merge commit (`gh pr merge --merge`), never squashed. Extension points and
  conflict hints: `docs/template.md`. In code, database and API a budget is a **workspace**
  (`workspaces`, `workspaceId`, `requireWorkspaceRole`); the UI and the domain docs say "budget"
  (ADR 0100).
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

Work items live in the owner's Leeroy, area **`BB`** (identifiers `BB-42`), via the `leeroy` MCP
server. Leeroy has no comments yet: notes go into the description. Pull requests stay on GitHub
(`CritterCorp-HQ/budget-budget`, via `gh`). See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
