# 0016 — Credit card payment categories

- **Status:** Accepted
- **Date:** 2026-11-15

## Context

[ADR 0010](0010-budget-rules.md) deferred credit cards: a card is an on-budget account, spending
reduces the category and the card balance goes negative. That works, but money for the statement
isn't visibly set aside. YNAB solves this with a payment category per card. The owner rarely uses
cards, and `main` runs with real data in which cards are ordinary accounts, so it must stay opt-in.
The rule must keep ADR 0010's property: sums per category and month, order independent, aggregated
in SQL.

## Decision

- **Opt-in per account.** `categories.payment_account_id` (nullable, unique, `ON DELETE CASCADE`
  to `accounts`) links a card (`type = credit_card`, on budget) to its payment category. The
  category keeps `kind = 'regular'` (a check constraint forbids the link on income): it is
  assigned to, targeted, hidden and moved like any other category and sits in a group
  "Kreditkartenzahlungen", created on demand (reusing the group of the other payment categories
  or one with that name). No new enum value: adding one and using it in a constraint in the same
  migration is not allowed by PostgreSQL, and nothing else needs the distinction.
- **Enabling** is `PATCH accounts/:id {paymentCategory: true}` (400 `not_a_credit_card` otherwise).
  **Disabling** clears the link and deletes the category when nothing refers to it (assignments,
  transactions, split lines, scheduled transactions, rules); else it stays as a regular category.
  Type and on-budget flag of an enabled card can't change (409); the category itself can't be
  deleted directly (409 `payment_category`).
- **Math.** For a card with payment category P, a categorized transaction or split line in a
  regular category C contributes `amount` to C (as before) and `−amount` to P. A transfer half in
  the card whose other half is in an on-budget account contributes `−amount` to P. Income lines
  and uncategorized transactions contribute nothing to P. The mapping is the pure function
  `categoryActivities` in core; the server groups by (category, payment category, month) in SQL
  and maps the sums, since the mapping is linear. Ready to Assign does not change.
- Because it is a plain sum, it applies to the card's entire history once enabled. If everything is
  categorized, `available(P) = −(card balance) + assigned to P`.
- **Not done:** YNAB's "credit card overspending" (overspending a category with a card creates debt
  that must be covered): overspending stays negative in its category as ADR 0010 says.

## Consequences

- Existing budgets are untouched until a card opts in; the migration only adds a nullable column.
- A card with existing debt shows P negative (under-funded) after enabling; the UI says this.
  Uncategorized card transactions make P and the card balance diverge until categorized.
- Reports that read category activity must use the same mapping (`categoryActivities`) to agree
  with the budget screen; payment categories show up as regular categories there.
- Total available is higher than with a plain card by what P holds; Ready to Assign is equal.
