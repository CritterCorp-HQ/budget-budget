# Roadmap

Milestones in order. Each ends with something usable.

## M0 — Foundation (done)

- [x] Repository, docs, ADRs
- [x] pnpm workspace: `core`, `server`, `web`
- [x] Server: config, Hono API, health endpoint, Drizzle schema + initial migration
- [x] Enable Banking: JWT auth and API client (unit-tested, not yet tried against the real API)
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

## M2 — Automatic bank import

- [x] Enable Banking setup wizard (credentials, validation, encrypted storage)
- [ ] Link bank, map accounts, import start date
- [ ] Scheduler (pg-boss), sync job, de-duplication, import history
- [ ] Re-authorization flow + expiry banner
- [ ] Healthchecks per connection, test ping
- [x] Approval of imported transactions, remembered deletions, balance adjustment ([ADR 0011](adr/0011-imported-transactions.md))
- [ ] Payee and category rules (management UI done; applied by the importer)

## M3 — Daily driver

- [ ] Transfers, splits, reconciliation
- [ ] Credit card payment categories (deferred, rarely used)
- [ ] Targets: balance, balance by date, set aside, refill ([budgeting.md](domain/budgeting.md#targets))
- [ ] Reports (spending, net worth)
- [ ] YNAB import (migrate existing budget)
- [ ] Published Docker image (GHCR), versioned releases

## Later

- OIDC login
- Other budgeting methods ([budgeting.md](domain/budgeting.md#other-budgeting-methods))
- Pending transactions
- Healthchecks management API
- Multi-currency budgets
- PWA / offline entry
