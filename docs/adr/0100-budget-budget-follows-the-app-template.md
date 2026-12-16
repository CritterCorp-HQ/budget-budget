# 0100 — Budget Budget follows the app template

- **Status:** Accepted
- **Date:** 2026-12-16

## Context

The platform of Budget Budget (accounts, sessions, sharing, updater, CI, releases) was exported
into the app template on 2026-11-30, without history, so the two repositories had no merge base.
Every platform fix had to be copied by hand, which already happened for the move to the
CritterCorp-HQ organization (BB-54) and was about to happen again for license and community files.
The template had also moved on: its data boundary is the **workspace** ([ADR 0027](0027-workspace-as-isolation-boundary.md)),
with workspace routes, single-person mode and the platform documents.

## Decision

Budget Budget is a regular clone of the template: `template` is a remote, its history is merged
into this one (BB-55), and platform changes arrive with `git merge template/main`
([template.md](../template.md#taking-template-updates)).

To make that merge conflict-free where it matters, the platform's word is used in code, database
and API: the budget a user works in is a **workspace** (`workspaces`, `workspace_members`,
`workspace_id` in every domain table, `/api/workspaces/:workspaceId/…`, `requireWorkspaceRole`).
The user interface keeps saying "Budget". What a workspace does not know, because it is not
platform, moved into a domain table: `budget_settings` holds the main currency and the budgeting
method, `GET`/`PATCH /api/workspaces/:workspaceId/budget-settings` read and change them (the
currency only before the first account exists), and `createWorkspace` ([workspaces/create.ts](../../apps/server/src/workspaces/create.ts))
adds them and the income category when a workspace is created.

Migration `0026_workspaces` renames the tables and columns in place and copies currency and method
into `budget_settings`; a database upgraded from 0025 has exactly the schema of a fresh one. The
template's own `0000_init` is not part of this history: migrations stay Budget Budget's.

Left as they are on purpose, because they are public surfaces other software depends on:

- the MCP tools (`list_budgets`, argument `budgetId`): they talk to AI assistants about budgets;
- the YNAB import (`/api/ynab/budgets`, YNAB's budgets are not workspaces);
- ADR numbers: Budget Budget's [0027](0027-personal-api-tokens.md) (API tokens) and the template's
  0027 (workspace as isolation boundary) share a number. Both are referenced from code and docs
  under that number; the file names tell them apart.

## Consequences

- Platform updates are a merge instead of copying; only the platform files Budget Budget extends
  (API tokens in the auth middleware and workspace routes, offline entry, the display name, the
  Healthchecks allowlist on the System page) can conflict, and each such place is small.
- API clients that called `/api/budgets…` (scripts, personal API tokens with `budgetIds`) have to
  use `/api/workspaces…` and `workspaceIds`; MCP clients are unaffected. Entries still waiting in
  the offline queue of a browser from before the update are read with their old `budgetId`.
- Everything the template adds later (single-person mode is already in, Budget Budget keeps it off)
  is available here without porting, and fixes found here should go to the template first.
