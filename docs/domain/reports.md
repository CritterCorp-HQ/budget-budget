# Reports

Four read-only reports under `/workspaces/:id/reports` (tab "Berichte"). All routes are under
`/api/workspaces/:workspaceId/reports`, viewer role, with `from` and `to` as months (`YYYY-MM`,
inclusive, `from ≤ to`, at most 120 months; otherwise 400 `invalid_range`). Account and category
ids are looked up within the budget (400 `invalid_reference`); ids are comma-separated lists.

Amounts are integer minor units end to end. The server sums per month in SQL
(`apps/server/src/reports/aggregate.ts`); gaps, totals, averages (rounded half away from zero) and
shares (basis points) come from pure functions in
[`packages/core/src/reports.ts`](../../packages/core/src/reports.ts). Charts only format them.

## Spending — `GET reports/spending?from&to&accountIds&categoryIds`

Spending is the activity definition of [budgeting.md](budgeting.md) with the sign flipped:
outflows minus refunds in regular categories of **on-budget** accounts, from the lines for splits
([ADR 0014](../adr/0014-split-transactions.md)).

- Not spending: the income category, tracking accounts, transfers between on-budget accounts.
  Transfers to a tracking account count with their category ([ADR 0012](../adr/0012-transfers.md)).
- Transactions without a category (and split lines without one) appear as one row with
  `categoryId: null` ("Unkategorisiert") and are part of the total. A category filter leaves
  them out.
- `accountIds` narrows to those on-budget accounts (closed ones included); `categoryIds` to those
  regular categories. Default: everything.
- Response: `months`, `categories[]` (`categoryId`, `name`, `groupId`, `groupName`, `perMonth`,
  `total`, `average`, `shareBp`; largest first, only categories with activity) and `total`.
  The share is relative to the total spending and 0 if that is not positive.
- Web: donut by group with drill-down into the group's categories, stacked bars per month by
  group, and a table with groups, categories, month columns, total, average and share.

## Income vs. expense — `GET reports/income-expense?from&to&accountIds`

Income = the income category; expense = everything else counted as spending above, including
uncategorized. Net = income − expense per month. Same account scope as spending.

## Net worth — `GET reports/net-worth?from&to`

Per month end, for **every** account of the budget (on-budget and tracking, closed ones as long as
they hold a balance): the balance is the running sum of all its transactions up to the end of the
month, so history is correct. Accounts with a positive balance add to `assets`, negative ones to
`debts` (a negative number); `net = assets + debts`. `current` is the last point. Transactions
dated after today but inside the last month are included in that month's end balance.

Scheduled transactions are not transactions ([ADR 0013](../adr/0013-scheduled-transactions.md))
and never show up in reports.

## Runway ("Puffer") — `GET reports/runway?from&to&accountIds`

How many days the available money would last at the usual spending, **without any income and
without touching savings**: a forward-looking measure of stability. Tab "Puffer" (code and English
UI: runway), shown nowhere else.

- **Available money**: the sum of the balances of the selected **on-budget** accounts at the end of
  each month, from all their transactions (like net worth, so history is correct and closed
  accounts count while they hold a balance). Negative balances (credit cards) reduce it. Tracking
  accounts never count, not even if passed in `accountIds` (they are ignored, as for spending).
- **Account filter**: `accountIds` selects the accounts that make up the available money. Default
  (empty): all on-budget accounts **except** the types `savings`, `investment` and `loan`. An
  on-budget loan's negative balance is not due tomorrow and would drive the runway to 0, and an
  investment account is "savings" in the sense of this report. They can still be selected
  explicitly.
- **Spending**: the [spending definition](#spending--get-reportsspendingfromtoaccountidscategoryids)
  over **all** on-budget accounts; the account filter does not narrow it, because every expense has
  to be covered. Transfers to a tracking account with a category (a loan payment) count, transfers
  between on-budget accounts (e.g. to the savings account) don't. Uncategorized outflows count
  (so do uncategorized inflows, with the sign flipped, as in the spending report). Interest
  bookings of a tracking loan account never show up as spending; in an on-budget loan account
  they are uncategorized outflows and count until they are categorized.
- **Usual spending** per point: the average per month of the **last 12 full months** up to that
  point, fewer if the budget is younger (counted from the month of the budget's first transaction;
  earlier months are not zero-spending months). The current, incomplete month never counts: for
  the current and any later month the window ends with the last full month.
- **Runway** = `available ÷ (average monthly spending ÷ 30.44)`, whole days. Integer math only:
  `days = round(available × 3044 × n ÷ (spending of the n months × 100))`; 30.44 days per month is
  a deliberate simplification.
- **Points**: one per month end of the range. The value for the current month is as of **today**
  (balance including everything up to today, not the end of the month), so the chart ends where
  `current` starts; `current` is always returned, whatever the range. Months after the current one
  use their month-end balance, including future-dated transactions.
- **Edge cases**: available money ≤ 0 → 0 days; no spending in the window (nothing spent, no full
  month yet, or refunds exceeding spending) → no value (`days: null`, "–"), not infinity. "No
  spending" wins over "no money".
- Response: `from`, `to`, `points[]` (`month`, `available`, `averageSpending`, `days`) and
  `current` (`date`, `available`, `averageSpending`, `days`).
- Web: stats (runway today, available money, average spending per month), a line chart of the
  days per month end and a table, newest first; presets as for net worth, plus the account filter.

**Difference to YNAB's "Age of Money"**: YNAB looks backwards (FIFO: the average age of the money
spent in the last 10 outflows, savings included). The runway answers "how long could I go on
without income, without cutting spending or touching my savings?". In a steady state both are
similar; with savings, irregular expenses or irregular income they diverge. A YNAB-compatible Age
of Money is out of scope.

## Range presets

"Last N months" are the N months ending with the current one; the default is the six full months
before plus the current month. `presetRange` in core.
