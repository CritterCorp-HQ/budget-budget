# 0017 — YNAB import: via the API, always into a new budget

- **Status:** Accepted
- **Date:** 2026-11-16

## Context

The owner's existing budget lives in YNAB, with years of transactions, assignments, schedules and
goals. Starting from zero is not an option, and the new app must not endanger the budgets that are
already in use. YNAB offers two ways out: a CSV export (separate files, lossy: no transfers links,
no category assignments per month, no goals) and the REST API with a personal access token, whose
`GET /plans/{id}` (formerly `/budgets/{id}`) returns the whole budget in one response.

## Decision

- **Source: the YNAB API.** The user pastes a personal access token in the UI. It is sent in the
  body of our request, used for the YNAB request(s) of that call and then dropped: never stored,
  never logged (the client's errors don't carry request details). `POST /api/ynab/budgets` lists
  the budgets, `POST /api/ynab/import` imports one. A **full export is one request** (YNAB allows
  200 per hour). The client asks for `/plans` first and falls back to the older `/budgets` paths
  on 404, since YNAB is renaming them. Responses are validated (zod) before anything is mapped.
- **Always into a new budget**, named after the YNAB budget (editable), owned by the importing
  user, currency from `currency_format.iso_code`. Merging into an existing budget is not offered:
  matching accounts, categories and payees reliably is a project of its own and a wrong merge
  corrupts real data. Importing again creates another budget.
- **One database transaction, batched inserts.** The mapping is a pure function from the export
  to a _plan_ of rows with final ids (`ynab/mapping.ts`); the writer (`ynab/import.ts`) inserts
  them in batches of 1000 rows in a single transaction, so on any error nothing is left behind.
  Both halves of a transfer go into the same `INSERT` (their foreign keys reference each other).
  A **dry run** (`dryRun: true`) does everything, produces the report and rolls back; the UI uses
  it as the preview, so the preview is exactly what the import will do.
- **Exact money.** YNAB amounts are milliunits. They are converted by the currency's decimal
  digits; a value that doesn't convert exactly (e.g. 12.345 in euros) fails the import with the
  transaction named. Nothing is rounded silently.
- **Verified, not trusted.** After writing, every account's balance is compared with YNAB's
  `balance`; any difference fails the import (it would be a bug). The report also compares the
  current month's available amount per category and Ready to Assign with YNAB's and lists the
  differences (below).
- **What is mapped and how** is in [docs/integrations/ynab.md](../integrations/ynab.md). Decisions
  worth keeping here:
  - Transfers keep both halves linked ([ADR 0012](0012-transfers.md)); an on-budget half to a
    tracking account keeps its category, categories that ADR 0012 doesn't allow are dropped.
  - Splits become lines ([ADR 0014](0014-split-transactions.md)). A line that is itself a transfer
    can't be represented: it is imported as an uncategorized line with a memo note and reported;
    the other account's side becomes an ordinary transaction.
  - YNAB's credit card payment categories enable our payment category for that card
    ([ADR 0016](0016-credit-card-payment-categories.md)) and receive their assignments.
  - Scheduled transactions become schedules ([ADR 0013](0013-scheduled-transactions.md)),
    including transfers. "Twice a month" and scheduled splits have no equivalent and are skipped
    and reported (guessing the second date would be wrong for someone). Schedules that are
    already due are entered by the next materialization run, with their old dates.
  - Goals become targets ([ADR 0015](0015-category-targets.md)) where the meaning is the same;
    incomplete goals are skipped and reported. Weekly "refill up to" goals become weekly refill
    targets. _Amended by [ADR 0020](0020-debt-categories.md):_ debt goals become monthly
    set-asides and, where the data fits, link their category to the loan account.
  - Reconciliation history, flags, notes, payee locations, import ids, YNAB's age of money and
    bank connections are not imported; bank accounts are linked afterwards in the new budget.
- **Known differences.** Account balances and transactions match YNAB exactly, but category
  _available_ amounts and Ready to Assign can differ, because two rules are different here:
  [ADR 0010](0010-budget-rules.md) keeps overspending in its category (YNAB deducts cash
  overspending from the next month's Ready to Assign) and
  [ADR 0016](0016-credit-card-payment-categories.md) doesn't implement YNAB's credit card
  overspending. The result lists the categories that differ; the UI explains why.

## Consequences

- Migrating is a one-time, reviewable operation that can be run as often as needed (each run is a
  separate budget that can be deleted).
- Nothing in the app depends on the import afterwards: no YNAB ids are stored, so a later delta
  import would need to match by content.
- YNAB's API changes (the `plans` rename shows they do) surface as a clear "unexpected response"
  error from the response validation instead of wrong data. The fixture in
  `apps/server/src/ynab/fixture.ts` documents the shape we rely on.
- A very large budget is held in memory once as the parsed export and once as the plan; for tens
  of thousands of transactions that is some tens of megabytes. The HTTP request can take a while;
  the web UI shows progress text and the dialog can't be closed while it runs.
- Because the preview and the import each fetch the export, one import uses two of YNAB's 200
  hourly requests.
