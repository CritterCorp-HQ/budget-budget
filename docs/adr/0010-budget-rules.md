# 0010 — Budget rules: negative balances roll over, one pool for Ready to Assign

- **Status:** Accepted
- **Date:** 2026-11-13

## Context

The budget engine needs fixed rules before data is entered: changing them later changes every
historical month of a real budget. YNAB's choices were the starting point; the open questions were
overspending, income timing, credit cards and targets.

The owner budgets income as soon as it arrives, often one or two months ahead, and wants to be
able to assign to whichever month they choose. Credit cards are rarely used.

## Decision

- **Overspending stays in the category.** A negative available amount carries over into the next
  month as is. It is not deducted from Ready to Assign (unlike YNAB's cash overspending).
  `available(c, m)` is therefore the plain running sum of assigned + activity up to `m`.
- **One pool for Ready to Assign.** Income counts from the month it's dated in. Assignments to any
  month — past, current or future — reduce it immediately:
  `ready_to_assign(m) = Σ income ≤ m − Σ all assignments`.
  There is no "budget last month's income" mode; assigning ahead covers that.
- **Credit cards are ordinary on-budget accounts** for now. Payment categories are deferred.
- **Targets** (balance, balance by date, set aside, refill) only compute what's needed; they don't
  change the rules above. Defined in [budgeting.md](../domain/budgeting.md#targets).

## Consequences

- The math is simple and order-independent: no clipping at month boundaries, so editing an old
  transaction only shifts the available amounts after it, and summaries are plain sums the
  database can aggregate.
- Overspending is visible where it happened instead of silently reducing next month's money;
  the user has to cover it actively. The budget screen must make negative categories obvious.
- Ready to Assign can go negative (assigned more than received so far). That's a warning, not an
  error.
- Adding YNAB-style credit card payment categories later is possible: they only move assignments
  between categories (done as an opt-in per card, see
  [ADR 0016](0016-credit-card-payment-categories.md)). Switching to YNAB's overspending rule later would need a per-budget setting,
  because it changes the result for existing months.
