# 0027 — The workspace is the boundary of all data

- **Status:** Accepted
- **Date:** 2026-11-30

## Context

The platform came from Budget Budget, where people share a budget. In the template that became the
**workspace**: people are members with a role, everything they create lives in it. Whether that
belongs into the platform at all was an open question: it sits between infrastructure and the
concrete application, and some apps may be used by one person only.

Two things decide it:

- **It is the most expensive thing to add later.** Separating data afterwards means touching every
  table, every query and every test, and one forgotten place is a leak between people who must
  not see each other's data. Everything else that a larger installation needs (see below) can be
  added next to what exists.
- **It keeps the door open for running an app as a hosted service** with many unrelated customers
  on one installation. The usual model for that is one shared database where every row carries
  its tenant's id; the workspace is that id.

## Decision

The workspace is the boundary of all data, in every app built from the template.

**Database** (enforced by `apps/server/src/db/schema.test.ts`):

- Every table belongs to exactly one workspace: a `NOT NULL` foreign key with `on delete cascade`
  leads to `workspaces`, directly (`workspace_id`) or through a parent that does (lines of a
  document). Deleting a workspace deletes all of its data, nothing else.
- The only exceptions are the platform's own tables outside any workspace (users, their login
  state, the workspaces), listed in that test. Adding one is a decision with a reason, because its
  rows are visible across workspaces.
- Unique constraints on user data are per workspace (`unique (workspace_id, name)`), never global:
  a global one tells a person that a name exists in someone else's workspace.

**API** (enforced by review and tests):

- Routes on workspace data live under `/api/workspaces/:workspaceId/…` and go through
  `requireWorkspaceRole(minimum)`. A workspace the user is no member of answers **404**, the same
  as one that doesn't exist; a role that is too low answers 403.
- Every query is scoped by `c.get("workspace").id`, never by an id from the body or query alone.
- **Every id the client sends is checked against that workspace**, not only the one in the path:
  a category, a parent record, a member to assign. An id from another workspace is answered like
  an unknown one (404 or 400). This is the classic hole in shared-database apps; each route test
  covers it with a second workspace (`test/world.ts` has `other` and an `outsider` for that).
- Everything else keyed by data — background jobs, uploaded files, caches, exports — carries the
  workspace id and checks it when it runs, not only when it is queued.

**UI**: an app whose people never share can create a workspace on first sign-in and hide the
switcher. The workspace stays in the data model either way. The template implements this as
single-person mode, switched on per app ([platform.md](../platform.md#single-person-mode)).

## Consequences

- New apps get data separation for free and can't easily lose it: the schema test fails for a
  table outside any workspace, and the route conventions are the same in every app.
- One extra level everywhere (URL, queries, tests). For single-person apps it is invisible but
  still there.
- What a **hosted service** would still need, all additive: open sign-up with email verification
  and password reset (there is no email yet), a customer or billing account above workspaces with
  plans and limits, an operator role instead of the self-hosted instance owner (who today sees
  every user of the installation), deployment without the updater and System page, and
  PostgreSQL row-level security on `workspace_id` as a second line of defence. A per-customer
  database is possible later for single large customers, because each workspace's data can be
  found by following its foreign keys.
- Budget Budget, where the platform started, scopes its data by budget in the same way. Its next
  ADR has to skip 0027 ([numbering](README.md#numbering)).
