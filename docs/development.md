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
the server's CSRF check requires — keep `APP_URL` at that value in development; open the app at
`http://localhost:5173`, the browser's `Sec-Fetch-Site: same-origin` passes the check). Copy the
setup token from the server log or use your configured `SETUP_TOKEN`. The first account you create
in a fresh development database becomes the instance owner.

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
| `pnpm demo` / `pnpm demo --reset`                               | complete instance with demo data, see below     |

## Demo instance

`pnpm demo` starts a complete instance with realistic demo data, for looking at the UI, design
feedback and screenshots. It needs no Docker and no `.env`, only PostgreSQL's server binaries
(macOS: `brew install postgresql@18`; Debian/Ubuntu: `postgresql-18`; elsewhere set `PG_BIN` to
the directory with `pg_ctl`). Each checkout or worktree gets its own database cluster in
`.local/demo/` and its own ports, so several demos run side by side:

```sh
pnpm demo           # first run: creates the database and seeds it (~20 s), then starts
pnpm demo --reset   # throw the data away and seed afresh, relative to today
pnpm demo --stop    # stop a database left running (e.g. after the terminal was closed)
```

It prints the address, `http://<worktree>.localhost:<port>` (browsers resolve every
`*.localhost` name to this machine; the per-worktree host name keeps the login cookies of
parallel demos apart). Log in as `demo@example.com` / `demo-demo-demo`; `sam@example.com` has the
same password and is an editor of the household budget. Server and web app run in watch mode,
so code changes show up right away (the server restarts, Vite hot-reloads). Ctrl+C stops server,
web app and database.

The data ([`apps/server/src/demo/dataset.ts`](../apps/server/src/demo/dataset.ts)) is
deterministic and relative to the day it is seeded: a two-person household with about two and a
half years of history (~2,000 transactions; checking, joint, savings, credit card with payment
category, cash, a closed account, an ETF depot with investment terms and a car loan with debt category and loan terms; splits,
transfers, tags, targets of every kind, schedules, rules, a reconciliation), six imported
transactions waiting for review, one overspent and some underfunded categories in the current
month, a second member and an open invitation, plus a small club budget. The seed
([`seed.ts`](../apps/server/src/demo/seed.ts)) goes through the API, so it follows the same
rules as the app; `seed.test.ts` keeps it working when the API changes. When the UI needs a state
the data doesn't show yet, extend the data set rather than clicking it together.

Homebrew's `postgresql@18` bottle may expect its files under `share/postgresql@18` and
`lib/postgresql@18` while it installs them without the suffix (`initdb` then fails with
"postgres.bki does not exist" or "could not access file dict_snowball"). Link them:
`ln -s ../opt/postgresql@18/share/postgresql /opt/homebrew/share/postgresql@18` and
`ln -s ../opt/postgresql@18/lib/postgresql /opt/homebrew/lib/postgresql@18`.

For agents and the Orca review loop, see [agents/ui-review.md](agents/ui-review.md).

## Trying the offline entry

The queue and the read cache work in `pnpm dev` and `pnpm demo` too: open the register, switch
DevTools → Network to _Offline_ and enter a transaction (it shows as "Ausstehend"), then go back
online and watch it sync. The service worker (installability, starting the app without a
connection) only exists in a production build, which `pnpm build` produces and the server serves
when `WEB_DIST=apps/web/dist` is set (DevTools → Application shows the manifest and the worker).
See [ADR 0030](adr/0030-offline-entry-and-pwa.md).

CI runs `check` (with the migration check), `typecheck`, `test`, `build`, and two end-to-end
tests on every push and PR, as parallel jobs. [`.github/e2e/app.sh`](../.github/e2e/app.sh) starts
server and updater from the sources (no image; run it locally with `pnpm db:up`) and checks the
first start: scheduler, owner sign-up, updater reachable.
[`.github/e2e/update.sh`](../.github/e2e/update.sh) needs images: `compose.yaml` with image v1,
update to v2 via the admin API, then to v3 on the Dev channel. Pull requests build only the amd64 images for the end-to-end test; the multi-arch image is
built and pushed only for `main` and releases, once all jobs are green. Every push to `main`
publishes the `edge` image (Dev channel), which the real installation may run, so **`main` is
always deployable**: work on branches, merge when green. Releases for the Stable and Beta channels
are cut separately ([releasing.md](operations/releasing.md)). Give pull requests user-facing
titles and a `type:` label (or `skip-changelog`), because they become the release
notes ([releasing.md](operations/releasing.md#release-notes)).

## Template updates

Platform code is shared with the app template (ADR 0100). To take its changes: `git fetch
template`, a branch, `git merge template/main`, resolve conflicts as described in
[template.md](template.md#taking-template-updates), rename what came in with
`node scripts/new-app.ts budget-budget "Budget Budget"`, `pnpm install && pnpm fix`, run test,
typecheck and check, open a pull request (`type: chore`) and merge it **with a merge commit**.

## Workflow

Work is planned and tracked as **work items** in the owner's Leeroy, in English, in this app's
area (its key is in `CLAUDE.md`; work items are named `KEY-42`). Agents use Leeroy's MCP server
([agents/issue-tracker.md](agents/issue-tracker.md)); pull requests, CI and releases stay on
GitHub. There is no roadmap file.

**A work item is not required.** Work that is planned, needs discussion, or is not done right now
goes into a work item (what and why, open questions, acceptance criteria). A request that can be
implemented immediately may exist as a pull request alone; the pull request description then
explains what it is about and why. Small things found on the way get their own work item (or their
own pull request) instead of growing the current change.

**Type, status, priority and labels.** Every work item has a type, a priority and at least one
topic label.

| Type    | For                                                                      | Statuses                                                                              |
| ------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Feature | New functionality                                                        | `Backlog` (not refined), `Ready` (refined), `In Progress`, `Implemented`, `Cancelled` |
| Issue   | Something doesn't work as intended (a bug)                               | `New`, `Confirmed`, `Investigating`, `Resolved`, plus the triage outcomes below       |
| Task    | Security work, maintenance, refactoring, CI, dependencies, documentation | `Backlog`, `Todo`, `In Progress`, `Done`, `Cancelled`                                 |
| Epic    | A larger piece of work whose work items are its children                 | `Backlog`, `Todo`, `In Progress`, `Done`, `Cancelled`                                 |

- **Priority** (a field): `high` (do next), `medium` (soon), `low` (nice to have). Pick the
  highest-priority open work item unless told otherwise.
- **Topic labels** name the area of the app, without a prefix: `Importer`, `Budget`,
  `Transactions`, `Rules`, `Accounts`, `Reports`, `Auth`, `UI`, `Ops`, `Integrations`. Several are
  fine; add one when none fits. Labels belong to the Leeroy workspace and are shared by all apps in
  it, so reuse an existing one where it fits.
- **Security work** is a Task with the label `Security` (and its topic labels).
- **Bug triage** uses the statuses of the Issue type: `Information needed` (waiting for the
  reporter), `Can not reproduce`, `Wont fix`, `Not a problem` (works as intended). Write why into
  the work item.
- A duplicate gets a `duplicate_of` relation to the original and is set to its cancelled status.

**Comments.** Leeroy has no comments yet. Notes, findings and answers go into the description,
appended under `## Notes` at the end with date and author; what is already there is not
rewritten to add a note.

**Refinement.** Before a feature is implemented it should be refined: a focused pass on how
exactly it should look and behave and what follows from that (edge cases, interactions with
existing features, data and migration impact, open decisions). It is usually done by interviewing
the owner, often, but not always, with the `grilling` skill from Matt Pocock's skills (`grill-me`
and `grill-with-docs` are variants of it). The outcome goes into the work item
(description, acceptance criteria, decisions) and hard-to-reverse decisions into an ADR.

- A feature in `Backlog` still needs refinement; once refined it moves to `Ready`. `Ready` means
  _has_ been refined. Missing information must default to "not refined": a feature created
  without a thought about refinement then stays in `Backlog` instead of being recorded wrongly.
  Never move a feature to `Ready` on a guess.
- A feature that is already written down in that depth when it is created (it contains the
  decisions and consequences a refinement would produce) may be created in `Ready` right away.
- As a rule only `Ready` features are implemented. For a simple feature the step may be skipped,
  but that is a deliberate decision, not the default. Issues and Tasks (bugs, chores,
  documentation and security work) are not refined.
- Agents: when asked to implement a feature that is still in `Backlog`, say so before starting
  (and suggest refining it first). Proceed without refinement only once the owner confirms it
  or has explicitly asked for it; mention it in the pull request.

**Work item content.**

- Title: short and user-facing, because it ends up in conversations and, via the pull request, in
  the release notes.
- Features: the problem, the goal, open questions, acceptance criteria. Hard-to-reverse decisions
  are settled in an ADR before or during implementation. Refine them before implementing
  ([Refinement](#refinement)).
- Issues (bugs): steps to reproduce, expected vs. actual behaviour, version/channel (see the System
  page). If it cannot be understood, ask and set `Information needed`; if it cannot be reproduced,
  say what was tried and set `Can not reproduce`.
- Dependencies are relations, not only text: "depends on" is `blocked_by`, a follow-up or a
  related work item `relates_to`, a part of a larger piece a child of it (`parent`).

**From change to merge.**

1. Branch off `main`, named after the work item if there is one (`feat/KEY-42-invite-by-email`,
   `fix/KEY-57-members-layout`), otherwise after the change (`feat/invite-by-email`). Set the work
   item to `In Progress`.
2. Implement it with tests and docs ([Conventions](#conventions)); run `pnpm test`, `pnpm typecheck`
   and `pnpm check`.
3. Open a pull request whose title is user-facing and ends with the work item's identifier
   (`Invite members by e-mail (KEY-42)`). The description explains what the change is about and
   why. The pull request gets the `type:` label for the release notes: Feature → `type: feature`,
   Issue → `type: bug`, Task with `Security` → `type: security`, other Tasks → `type: chore` or
   `type: documentation`; without a work item the label that fits (or `skip-changelog`).
4. Merge only when CI is green. `main` is deployed. Then set the work item to its completed status
   (`Implemented`, `Resolved`, `Done`): nothing in GitHub closes it.

Work items that are done are set to completed once their pull request is merged, never left open
as a to-do. What turned out differently than described is written into the work item or the pull
request.

## Working with agents

How the owner works with coding agents in this project. It complements [Workflow](#workflow).

**Merging.** Check CI with `gh pr checks` and merge only once the jobs are listed as passed.
`gh pr checks --watch` right after creating a pull request can exit before the checks have
registered, so look at the list afterwards.

**Decisions.** Where a domain question has a well-known reference product (for example YNAB for
budgeting), the owner is usually fine with that product's behaviour as the default when nothing
else was said. Record such choices (ADR, pull request description) and list them for review
instead of blocking on a question.

**Parallel work.** When asked to parallelize (milestones, several work items at once):

- One agent per work item or area, on a cheaper model, each in its own worktree, working up to a
  green pull request. The coordinating agent reviews each pull request, merges when good,
  otherwise fixes it until it is mergeable. Feature agents may self-merge on green CI if the
  owner says so; security work always stops at a green pull request for audit.
- Split by non-overlapping areas. Shared foundations (an endpoint several agents need) are built
  first, by the coordinator. Give agents merge rules for shared files (router, i18n, migrations,
  docs index) and reserve ADR and migration numbers per agent up front.
- Merging one pull request usually makes others conflict (migrations, docs index): send the
  agent back to rebase, or rebase and regenerate migrations yourself.
- Agents can die on session limits, often all at once: resume each after the reset. Parallel
  agents overload the machine and local database tests then time out: rerun before chasing
  failures.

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
- **Supply chain** ([ADR 0025](adr/0025-signed-images-and-verified-updates.md)): every `uses:` in a
  workflow is pinned by full commit SHA with the version as a comment, every `FROM` in the
  `Dockerfile` by digest (Dependabot moves both; `apps/updater/src/supply-chain.test.ts` fails on
  anything else), and workflows start from `permissions: contents: read`: only the job that
  pushes and signs images gets `packages: write` and `id-token: write`. Resolve a tag to its
  **commit** (annotated tags!) before pinning, see
  [releasing.md](operations/releasing.md#pinned-dependencies-and-dependabot). Anything the
  updater runs or installs from a pulled image must come after the signature check. Tests inject a
  fake `ImageVerifier`; the real policy and cosign only run in CI on `main`.
- **Docs** are updated in the same change as the behaviour they describe. Hard-to-reverse
  decisions get an ADR in `docs/adr/`.
- **Brand color: green.** Green is the primary color of Budget Budget (`primaryColor: "green"` in
  `apps/web/src/theme.ts`, logo with green background in `apps/web/public/`). Colors are kept
  consistent across the whole suite of apps: each app has its own primary color, so don't change
  it per app on a whim. Semantic colors (red for overspent, teal for funded/positive, …) stay as
  they are.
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
