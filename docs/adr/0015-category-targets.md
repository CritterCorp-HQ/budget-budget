# 0015 — Category targets

- **Status:** Accepted
- **Date:** 2026-11-15

## Context

The rules of [docs/domain/budgeting.md#targets](../domain/budgeting.md#targets) (balance, balance by
date, set aside, refill) say how much a category still needs in a month. They were written before
the storage existed. We need a place for the definitions that keeps the arithmetic out of SQL and
doesn't tempt anyone to treat targets as money.

## Decision

- **One current definition per category**: table `category_targets` with `category_id` as primary
  key (`ON DELETE CASCADE`), `type` (`balance`, `balance_by_date`, `set_aside`, `refill`), `amount`
  (> 0, minor units), `target_month` (`balance_by_date`, first day of the month), `period_unit`
  (`weeks`/`months`/`years`, also for refill), `period_count` (≥ 1) and `due_date`
  (`set_aside`: next due date; `refill` in months/years: a date in the first month of a period, the UI
  stores the first of the month; `refill` in weeks: a refill date). A check constraint ties the nullable columns to the type, so no row can be
  half-filled. Columns instead of a JSON blob: the shape is small, fixed and checkable.
- **No history.** Changing or removing a target recomputes `needed` and progress of **past months**
  too, since they are derived from the current definition and the recorded assignments. That is
  deliberate: targets are advisory and never move money, so a retroactive change can't corrupt
  balances; keeping versions per month would cost an effective-date model for little gain.
- **`due_date` is not advanced** when it passes: the period containing a month is derived from the
  stored date and the period length (`packages/core/src/targets.ts`), so nobody has to roll dates
  forward and viewing an old or future month works without writes.
- **Computation is pure and lives in core** (`targetNeeded`, `targetProgress`, `targetStatus`,
  `assignedWindowStart`). Inputs come from what the month summary already has: `available`,
  `start = available − assigned − activity` (the balance entering the month), `assigned`, and, for
  set-asides over longer periods only, the sum assigned in the months after the previous due month
  and before the current one (one extra query, only when such a target exists).
- **Interpretation of the contract** where it was open:
  - "Weekly and monthly" count due dates (`X × due dates in m`) for every weekly target and for a
    set-aside every **1** month; set-asides every N > 1 months and all yearly ones are spread
    over the months until the due date.
  - The period's "assigned since the last due date" starts in the month **after** the previous due
    date's month; assignments in the due month still belong to the period ending then.
  - Before the first stored due date the first period applies (spread over the months until it).
  - Balance by date uses the whole remaining months including the current one, at least 1 (a past
    target month asks for everything at once). Balance has no monthly need; `funded` means
    balance reached.
  - A monthly refill period is "every N months counted from the month of `due_date`", also
    backwards.
  - **Amendment: weekly refill.** Refill also takes `weeks` (YNAB's weekly "refill up to" goals;
    migration 0012 relaxes the check constraint). The category has to hold `amount` for every
    refill date of the month, counted like the due dates of a weekly set-aside, so
    `needed = amount × dates − start` (a month without a date needs nothing); progress is
    `(available + spent) ÷ (amount × dates)`, null without a date.
  - **Amendment: yearly refill.** Refill also takes `years` (migration 0016 relaxes the check
    constraint again): a period of 12 × `count` months, anchored like the monthly one (stored as
    the first of a month); `needed = amount − start` in the first month of each period
    (superseded for longer periods by the next amendment).
  - **Amendment: spread refill.** A refill over longer periods (every N > 1 months, every N
    years) no longer asks for everything in the refill month; it spreads like a set-aside over
    longer periods, but stays balance-based. The stored date is the **due month F**; the amount
    is spread over the N months (12 × N for years) ending with F, F included; the previous due
    month belongs only to its own window. `needed(m) = ceil((amount − start) ÷ months left until
    F, including m) − assigned in m`, never negative, so leftovers reduce the need and spending
    or overspending raises the remaining installments; the extra cent comes first (400 € over 3
    months: 133.34, 133.33, 133.33). Months before the first window need nothing. Progress stays
    `(available + spent) ÷ amount` and turns funded as soon as the month's installment is
    assigned. Weekly refill and refill every 1 month are unchanged. Always on, no setting: existing
    targets and past months are recalculated (no history, advisory only). No schema change; the
    dialog calls the date "Due in month".
- **API**: `PUT/DELETE /api/budgets/:budgetId/categories/:categoryId/target` (editor; validated per
  type with zod; the income category and foreign categories are 404) and
  `POST …/months/:month/assign-needed` (`{ categoryIds? }`). Reading is part of the month summary
  (`categories[id].target` with `needed`, `progress`, `funded`, and `neededTotal`).
  Assign-needed runs in one transaction under the budget row lock, computes from the committed
  state and adds `needed` to the assigned amounts, so repeating it is a no-op.

## Consequences

- Targets never change balances or Ready to Assign on their own; only "assign what's needed" writes,
  using the ordinary `category_months` rows.
- Changing a target changes how past months look (see above). Historical accuracy of "was this
  month funded as planned" is not a goal.
- The month summary does one more small query (definitions), plus one for long-period set-asides.
- Credit card payment categories and other special categories can get targets through the same
  table later, or be excluded in the route, without a migration.
