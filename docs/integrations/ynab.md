# Migrating from YNAB

Decision: [ADR 0017](../adr/0017-ynab-import.md). Code: [`apps/server/src/ynab/`](../../apps/server/src/ynab/)
(mapping, writer, routes) and
[`apps/server/src/integrations/ynab/`](../../apps/server/src/integrations/ynab/) (API client, types).

## How to import

1. In YNAB: **Account Settings → Developer Settings → New Token**, confirm the password, copy the
   token. (<https://app.ynab.com/settings/developer>)
2. Budgets overview → **Aus YNAB importieren** (Import from YNAB), paste the token. It is used for
   this import only and neither stored nor logged; delete it in YNAB afterwards if you like.
3. Choose the budget and, if you like, rename the new one.
4. The app reads the budget and shows a **preview** (nothing is created yet): counts, the balance
   check, the differences to YNAB, and everything that could not be imported.
5. **Importieren** creates the budget in one go. If anything fails, nothing is left behind.

The import always creates a **new budget** owned by you; existing budgets are never touched.
Run it again for another budget (or a fresh copy). Each run reads the full budget with one YNAB
request (limit: 200 per hour); preview and import each read once.

## API

Session required; any logged-in user.

| Request                                                                      | Answer                                                         |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `POST /api/ynab/budgets` `{ token }`                                         | `{ budgets: [{ id, name, lastModifiedOn, currency }] }`        |
| `POST /api/ynab/import` `{ token, ynabBudgetId, name?, currency?, dryRun? }` | `{ workspaceId, report }`; `workspaceId` is null for a dry run |

`currency` is only needed if YNAB doesn't state the budget's currency. Errors: `400 invalid_token`
(YNAB rejects the token), `400 ynab_forbidden`, `404 ynab_budget_not_found`, `429 ynab_rate_limited`,
`502 ynab_unavailable` (network, timeout, 5xx, unexpected response), `422 import_failed` with a
`code` (e.g. `amount_not_exact`, `split_mismatch`, `balance_mismatch`) and `message`. The request
body is limited to 16 KB.

## What is imported and how

| YNAB                            | Here                                                                                                                                                                                                                                                                   |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Budget name, currency           | Name of the new budget (editable), currency from `currency_format.iso_code`                                                                                                                                                                                            |
| Accounts (not deleted)          | Accounts in YNAB's order; on budget / tracking and closed are kept; no bank connections                                                                                                                                                                                |
| Account types                   | checking, savings, cash → same; creditCard, lineOfCredit → `credit_card`; otherAsset → `other`; mortgage, autoLoan, studentLoan, personalLoan, medicalDebt, otherDebt, otherLiability → `loan`; unknown → `other` (reported)                                           |
| Category groups and categories  | In order, hidden flags kept; deleted ones and YNAB's internal group skipped; an emoji at the start of a name becomes the category's icon ([category icons](../domain/budgeting.md#category-icons))                                                                     |
| "Inflow: Ready to Assign"       | The income category                                                                                                                                                                                                                                                    |
| Credit card payment categories  | The card's payment category ([ADR 0016](../adr/0016-credit-card-payment-categories.md)) in the group "Kreditkartenzahlungen"; found by the group "Credit Card Payments" (or a group whose categories are all named like cards) and the category name = the card's name |
| Months: `budgeted` per category | Assigned amounts per category and month (zero amounts are not stored); assignments to deleted categories are reported                                                                                                                                                  |
| Payees                          | Only used ones, unique by name ignoring case; transfer payees and "Starting Balance" are no payees                                                                                                                                                                     |
| Transactions                    | Date, amount, payee, category, memo, cleared (`uncleared`/`cleared`/`reconciled`), approved; flags ignored; no bank `import_id`                                                                                                                                        |
| Transfers                       | Both halves linked ([ADR 0012](../adr/0012-transfers.md)); the on-budget half to a tracking account keeps its category; categories not allowed there are dropped; a half without a consistent counterpart becomes a plain transaction (reported)                       |
| "Starting Balance"              | Keeps its category (income) and is marked `starting_balance` if it is the account's first transaction                                                                                                                                                                  |
| Splits (subtransactions)        | Split lines ([ADR 0014](../adr/0014-split-transactions.md)); a transfer line becomes an uncategorized line with the memo "Transfer → account", and the other account's side an ordinary transaction (both reported)                                                    |
| Scheduled transactions          | Schedules ([ADR 0013](../adr/0013-scheduled-transactions.md)), incl. transfers; see below                                                                                                                                                                              |
| Goals                           | Targets ([ADR 0015](../adr/0015-category-targets.md)); see below                                                                                                                                                                                                       |
| Debt categories                 | A category with a `DEBT` goal is linked to the loan ([ADR 0020](../adr/0020-debt-categories.md)) when its data already fits; see below                                                                                                                                 |

Not imported: reconciliation history (cleared and reconciled states are), flags, account and
category notes, payee locations, age of money, YNAB's loan details.

### Frequencies

| YNAB              | Schedule                                                                       |
| ----------------- | ------------------------------------------------------------------------------ |
| `never`           | once                                                                           |
| `daily`           | every 1 day                                                                    |
| `weekly`          | every 1 week                                                                   |
| `everyOtherWeek`  | every 2 weeks                                                                  |
| `every4Weeks`     | every 4 weeks                                                                  |
| `monthly`         | every 1 month                                                                  |
| `everyOtherMonth` | every 2 months                                                                 |
| `every3Months`    | every 3 months                                                                 |
| `every4Months`    | every 4 months                                                                 |
| `twiceAYear`      | every 6 months                                                                 |
| `yearly`          | every 1 year                                                                   |
| `everyOtherYear`  | every 2 years                                                                  |
| `twiceAMonth`     | **skipped and reported** (no equivalent; create two monthly schedules by hand) |
| scheduled split   | **skipped and reported**                                                       |

The next occurrence is YNAB's `date_next`. The anchor day (which keeps "the 31st" after short
months) is `date_first` if `date_next` lies on the series starting there, else `date_next`.
Schedules whose date is already due are entered by the next materialization run (daily 00:02 or
restart), with their old dates; the report mentions how many. Categories of scheduled transfers
follow ADR 0012 (kept only from an on-budget to a tracking account).

### Goals

| YNAB goal                                         | Target                                                                                                     |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `TB` target category balance                      | balance                                                                                                    |
| `TBD` target balance by date                      | balance by date (month of the target date)                                                                 |
| `MF` monthly funding                              | set aside, every month (due date: `goal_day` of the current month, last day if none)                       |
| `NEED`, set aside (`goal_needs_whole_amount`)     | set aside, every `cadence` (due date: `goal_target_date`, else derived from `goal_day` for monthly/weekly) |
| `NEED`, refill up to (`!goal_needs_whole_amount`) | refill, every `cadence` in months (years × 12), due month = month of `goal_target_date`                    |
| `NEED` without repetition (cadence 0)             | balance by date (month of the due date)                                                                    |
| `NEED` weekly refill                              | refill, every N weeks (due date: `goal_target_date`, else next `goal_day` weekday)                         |
| `DEBT` monthly debt payment                       | set aside, every month (due date: `goal_day` of the current month, last day if none), like `MF`            |
| unknown types, no amount/date/mode                | **skipped and reported**                                                                                   |

Cadence: `1` = every N months (`goal_cadence_frequency`), `2` = every N weeks, `3`…`12` = every
2…11 months, `13` = every N years, `14` = every 2 years.

### Debt categories

YNAB's API doesn't say which category belongs to which loan account, so the link is derived: a
category with a `DEBT` goal is linked to a tracking account when **all** of its transactions are
transfers to that one account (without transactions: the account with the same name), no split
line uses it, every transfer from an on-budget account to that account is in the category, and
the account isn't linked to another category. That is the state the link requires
(ADR 0020), so nothing is converted or changed. If one condition fails, the category stays an
ordinary one, the goal is still imported as a monthly target, and the report lists "Schuldenkategorie
nicht verknüpft" with the reason; the user can link it in the budget afterwards. Scheduled
transfers to a linked account get its category, a schedule in the debt category that is no
transfer to it loses the category.

## The result

- **Counts** per entity.
- **Balances:** every account's balance here against YNAB's `balance`. They must match to the
  cent, otherwise the import fails.
- **Differences:** for the current month (the latest month YNAB has up to today), every category
  whose _available_ amount differs from YNAB's, and Ready to Assign. These differences are
  expected where YNAB's overspending or credit card handling kicks in; see ADR 0010 and 0016.
- **Not imported or adjusted:** grouped by reason, with the first 15 examples each.

## Notes

- Amounts are converted from milliunits by the currency's decimals. One that doesn't fit (e.g.
  12.345 in euros) aborts the import and names the transaction.
- YNAB renamed budgets to "plans"; the client tries `/plans` and falls back to `/workspaces`.
- After the import: link your bank accounts in the new budget (Bankimport); the first sync
  matches the imported transactions by amount and date like any hand-entered ones (ADR 0011).
