# 0004 — Money as integer minor units

- **Status:** Accepted
- **Date:** 2026-11-13

## Context

Floating point can't represent most decimal amounts exactly (`0.1 + 0.2 !== 0.3`). A budgeting app
that's off by a cent loses trust immediately. Banks deliver amounts as decimal strings.

## Decision

- All amounts are integers in the currency's minor unit (cents for EUR), signed (negative =
  outflow).
- Database: `bigint`. JavaScript: `number`, checked with `Number.isSafeInteger` (exact up to
  ±9·10¹⁵ minor units). JSON carries plain integers.
- Decimal strings are parsed digit by digit (`parseDecimal` in `@budget-budget/core`), never via
  `parseFloat`. The minor-unit exponent comes from `Intl` (EUR 2, JPY 0, BHD 3).
- Formatting for display happens only at the edge (`formatMoney`).

## Consequences

- Arithmetic is exact and cheap. Division (e.g. splitting an amount in three) needs an explicit
  rounding rule at the call site.
- `number` instead of `bigint` avoids JSON serialization pain; the safe-integer range is far beyond
  any household budget.
