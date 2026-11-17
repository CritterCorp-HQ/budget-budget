# Roadmap

Milestones in order. Each ends with something usable.

## M0 — Foundation (done)

- [x] Repository, docs, ADRs
- [x] pnpm workspace: `core`, `server`, `web`
- [x] Server: config, Hono API, health endpoint, Drizzle schema + initial migration
- [x] Enable Banking: JWT auth and API client (unit-tested; used with a real bank since M2)
- [x] Healthchecks ping client
- [x] Dockerfile, Compose, CI
- [x] Mantine as UI framework
- [x] Private GitHub repository, images on GHCR (`edge` from `main`)
- [x] Semi-productive deployment: `compose.yaml` + `update.sh` with backup before update
- [x] Updates from the admin page (updater sidecar), tested end to end in CI
- [x] First deployment on the server

## M1 — Log in and budget by hand (done)

- [x] Authentication (better-auth, email + password), first user becomes owner; admin page for
      instance owners only ([ADR 0007](adr/0007-authentication-with-better-auth.md))
- [x] Budgets, invite members, roles
- [x] Manual accounts, transactions (fast entry, keyboard-first)
- [x] Categories and groups
- [x] Budget engine in `packages/core` (rules decided: [ADR 0010](adr/0010-budget-rules.md))
- [x] Budget screen: assign, move money, Ready to Assign
- [x] i18n (German, English)

## M2 — Automatic bank import (done)

- [x] Enable Banking setup wizard (credentials, validation, encrypted storage)
- [x] Link bank, map accounts, import start date
- [x] Re-authorization flow + expiry banner
- [x] Healthchecks per connection, test ping
- [x] Scheduler (pg-boss), sync job, de-duplication, import history
- [x] Approval of imported transactions, remembered deletions, balance adjustment ([ADR 0011](adr/0011-imported-transactions.md))
- [x] Payee and category rules

## M3 — Daily driver (done)

Required by the owner before Budget Budget counts as a daily driver (found while using M2):

- [x] Transfers between accounts, incl. from an on-budget account to a tracking account (e.g.
      paying off a loan tracked as an account): the transaction appears in both accounts and the
      on-budget side gets a category, because it is money spent
- [x] Recurring transactions: expected ones that the bank import matches don't need approval
- [x] Apply rules to existing transactions afterwards (workflow: see a new transaction, create a
      matching rule, apply it right away)
- [x] "Create rule from this transaction": prefilled with a condition that matches it
- [x] Readable bank texts: the remittance information (mandate reference, creditor ID, …) is
      often very long and must not end up as an unreadable memo that breaks the register layout

Further:

- [x] Splits ([ADR 0014](adr/0014-split-transactions.md)), reconciliation
- [x] Credit card payment categories, opt-in per card ([ADR 0016](adr/0016-credit-card-payment-categories.md))
- [x] Targets: balance, balance by date, set aside, refill ([budgeting.md](domain/budgeting.md#targets))
- [x] Reports (spending, income vs. expense, net worth; [reports](domain/reports.md))
- [x] YNAB import (migrate existing budget; [ADR 0017](adr/0017-ynab-import.md))
- [x] Published Docker image (GHCR), versioned releases with update channels Stable/Beta/Dev
      ([releasing.md](operations/releasing.md))

## Backlog (owner's priorities)

Found by the owner while testing M3. Priority 1 = as soon as possible … 5 = nice for the future.

- [x] **[1]** **Quick budgeting by target:** on a category, a group or the whole budget, assign exactly what's needed to meet the targets (#42)
- [x] **[2]** **Quicker budgeting by history:** on a category, a group or the whole budget, assign the average of the last 3 months / of all time, of what was assigned / spent (four options) (#42, [budgeting.md](domain/budgeting.md#quick-budgeting-by-history))
- [x] **[2]** **Target in the UI instead of the name:** the owner used to write the need into the category name ("Grundsteuer - 150,31€/Quartal"); with a target defined, the UI shows amount and period itself (#43)
- [x] **[2]** **Emoji per category** used as its icon (so far part of the category name); existing names are converted with "Als Symbol übernehmen" in the edit mode (#43, [budgeting.md](domain/budgeting.md#category-icons))
- [x] **[3]** **Debt targets** (YNAB's debt goals, not imported so far): a category linked to an account; every transaction in that category is always a transfer to that account (#45, [ADR 0020](adr/0020-debt-categories.md))
- [ ] **[4]** **AI integration** — MCP server, an API inside the app or something else; to be specified

Also requested by the owner:

- [x] **Two-factor authentication** with TOTP and backup codes, optional per user (#44, [ADR 0021](adr/0021-two-factor-authentication-with-totp.md))
- [x] **Filter the budget screen**, e.g. to categories with shortfalls (#41)

## Later

- OIDC login
- Other budgeting methods ([budgeting.md](domain/budgeting.md#other-budgeting-methods))
- Pending transactions
- Healthchecks management API
- Multi-currency budgets
- PWA / offline entry
