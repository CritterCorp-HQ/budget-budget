# Budgeting

## Zero-based envelope budgeting (default)

The model follows YNAB's four rules: every euro gets a job, embrace true expenses, roll with the
punches, age your money. In practice:

- Money that arrives in an **on-budget account** and is categorized as income lands in
  **Ready to Assign** (RTA).
- The user **assigns** money from RTA to **categories** (envelopes) per month.
  RTA should reach exactly zero — that's the "zero-based" part.
- Spending is a transaction categorized into a category; it reduces that category's
  **available** amount.
- Whatever is left in a category **rolls over** into the next month.
- Moving money between categories is just changing assignments.

### Definitions

For a category `c` and month `m` (all amounts in minor units):

```
assigned(c, m)   = category_months.assigned
activity(c, m)   = Σ amount of transactions in on-budget accounts with category c, dated in m
available(c, m)  = carryover(c, m - 1) + assigned(c, m) + activity(c, m)
carryover(c, m)  = available(c, m)      if ≥ 0
                   0                    if < 0   (cash overspending, see below)
```

```
ready_to_assign(m) = Σ income up to and including m
                   − Σ assigned over all categories and all months, including months after m
                     (assigning ahead reduces what's left now)
                   − Σ cash overspending of months before m
```

Transfers between two on-budget accounts are not income or spending and carry no category.
Transfers between an on-budget and a tracking account need a category (they leave or enter the
budget).

### Open questions

To decide before implementing the budget engine (`packages/core`):

- **Overspending:** YNAB deducts cash overspending from next month's RTA, and turns credit card
  overspending into debt. Do we copy that, or make overspending carry over as negative available?
- **Credit cards:** YNAB's payment categories (spending on a card moves money from the spending
  category to the card's payment category). Needed if credit cards are used for day-to-day
  spending.
- **Income timing:** income available in the month it arrives, or "next month" mode
  (budgeting last month's income)?
- **Goals / targets:** monthly amount, target balance by date, "needed for spending" — which ones,
  and how they're displayed.

## Other budgeting methods

A budget has a `method` (`budgets.method`, currently only `zero_based_envelope`). Accounts,
transactions, payees and categories are method-agnostic; a method defines:

1. which per-month state it stores (zero-based: `category_months.assigned`),
2. how a month summary is computed from that state plus transactions
   (an implementation of a `BudgetingMethod` interface in `packages/core`),
3. which budget screen the UI shows.

Candidates to define later:

- **Spending limits without rollover** — a fixed monthly limit per category, reset every month.
- **Percentage-based** (e.g. 50/30/20) — targets are shares of income instead of amounts.
- **Tracking only** — no planning, just categorized spending and reports.

Rule of thumb: add a method only once its UI is clearly different from zero-based; small
variations (rollover on/off per category) should be category settings instead.
