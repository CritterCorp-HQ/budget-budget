# App Template

Self-hosted web app on the shared platform (accounts, 2FA, workspaces with roles and invitations,
self-updating Docker deployment with signed images). <!-- Replace with one sentence on what this app does. -->
Start with `docs/vision.md` (hard requirements), `docs/architecture.md` and `docs/platform.md`.
`docs/template.md` explains what came from the template and how template updates come in.

## Commands

- `pnpm test` · `pnpm typecheck` · `pnpm check` (Biome; `pnpm fix` to autofix) — run all three before finishing a change
- `pnpm demo` — complete instance with demo data per worktree, no Docker (`--reset` reseeds);
  for UI work and screenshots see `docs/agents/ui-review.md`
- `pnpm dev` — server :3000 + web :5173 (needs a PostgreSQL, `pnpm db:up` with Docker, and `.env`)
- `pnpm --filter @app-template/server db:generate --name <name>` after editing `apps/server/src/db/schema.ts`

pnpm comes via Corepack (`corepack pnpm …` if the global pnpm is a different version).

## Workflow

- Planned and larger work lives in Leeroy as work items (English; type, priority, topic labels;
  see "Issue tracker" below); a request that can be done right away needs no work item, a pull
  request alone is enough. Branch per change, the PR title ends with the identifier (`… (KEY-42)`),
  the description explains what and why, the PR gets the `type:` label matching the work item's
  type (or `skip-changelog`). After merging, set the work item to its completed status: nothing
  closes it automatically. Details: `docs/development.md#workflow`.
- Features are refined before implementation (status `Backlog` = needs refinement, `Ready` =
  refined). If asked to implement a feature still in `Backlog`, point that out first; skipping
  refinement must be a deliberate decision. See `docs/development.md#refinement`.
- Merging, default decisions and parallel agent work: `docs/development.md#working-with-agents`.
- There is no roadmap file; planned work is the area's open work items (`find_work_items`).

## Rules

- The server runs `.ts` directly via Node type stripping: erasable syntax only (no `enum`,
  parameter properties, `namespace`), relative imports end in `.ts`.
- Pure domain logic goes into `packages/core`; integrations take an injected `fetch` and are tested without network.
- The workspace is the boundary of all data (ADR 0027): tables belong to one via a cascading
  `NOT NULL` foreign key (`db/schema.test.ts` checks), routes under `/workspaces/:workspaceId/…` go
  through `requireWorkspaceRole`, and every id from the client is checked against that workspace.
- Infrastructure config via env; everything user-facing (credentials, schedules, URLs) via UI + database.
- Update the docs in `docs/` together with behaviour changes; hard-to-reverse decisions get an ADR (`docs/adr/`).
- Docs and code in English; UI German first, no hard-coded UI strings (`apps/web/src/i18n/`).
- UI with Mantine components; no Tailwind or other utility-class CSS.
- `main` is deployed (image `edge`): work on branches, merge only when CI (incl. the e2e update
  test) is green, never edit a migration that is on `main`.

## Agent skills

### Issue tracker

Work items live in the owner's Leeroy, area **`<KEY>`** (identifiers `<KEY>-42`; set when the app is
created, see `docs/template.md`), via the `leeroy` MCP server. Leeroy has no comments yet: notes go
into the description. Pull requests stay on GitHub (`CritterCorp-HQ/app-template`, via `gh`). See
`docs/agents/issue-tracker.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
