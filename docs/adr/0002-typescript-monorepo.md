# 0002 — TypeScript monorepo, server runs on Node type stripping

- **Status:** Accepted
- **Date:** 2026-11-13

## Context

The app has a rich web UI, an API, and an importer. Budget logic (Ready to Assign, carryover) is
needed on the server and is useful in the browser for instant feedback. It's a one-person project,
so one language and one toolchain keep the overhead low.

## Decision

- TypeScript for everything, in a pnpm workspace: `apps/server`, `apps/web`, `packages/core`.
- The server runs its `.ts` sources directly with Node ≥ 24 type stripping — no build step, no
  bundler for the backend. The compiler (`tsc`, TypeScript 7) is used for type checking only.
- To make that work, `tsconfig.base.json` enforces `erasableSyntaxOnly` and `.ts` import
  extensions. Workspace packages are consumed as source; they must stay outside `node_modules`
  (Node doesn't strip types there), which pnpm's symlinked workspace layout guarantees.
- Biome for linting and formatting, Vitest for tests.

## Consequences

- One `node src/main.ts` in dev and production; stack traces point at real source lines.
- No `enum`, parameter properties or namespaces in our code.
- The Docker image keeps the workspace layout instead of using `pnpm deploy` (which would copy
  workspace packages into `node_modules`).
- If a dependency ever requires non-erasable syntax in our own code, we'd add a bundler
  (tsdown/esbuild) for the server — a contained change.
