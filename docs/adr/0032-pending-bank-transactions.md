# 0032 — Pending bank transactions

- **Status:** Accepted
- **Date:** 2026-12-14

## Context

The importer only took booked transactions, so card payments the bank had reserved showed up days
late and the register lagged behind reality (BB-5). Pending entries usually change their id (and
sometimes amount and date) when booked, so de-duplicating by import id is not enough.

## Decision

- Pending (`PDNG`) entries are imported as normal rows with `transactions.pending = true`,
  uncleared and unapproved. They count towards balances and activity, like a payment entered by
  hand; they stay out of the cleared balance, so the difference to the bank's booked balance does
  not change.
- Each sync reconciles the pending rows first: same id → follow the bank or become the booking;
  new booked id with exactly one pending row of the same amount within ±10 days → that row becomes
  the booking and keeps the user's edits; a pending row the bank no longer lists is deleted.
- A pending entry never takes over a hand-entered transaction or a schedule's occurrence; it is
  not imported while one fits, and the booking takes that transaction over as before (ADR 0011,
  0013). Otherwise the payment would be counted twice for days.
- Pending rows are never linked as transfers (rule action, debt category): they may vanish.

## Consequences

- One boolean column; the register shows a clock icon on pending rows.
- Unverified assumption: the request parameter `transaction_status=PDNG` and that banks list
  pending entries at all. A bank that refuses the request just behaves as before.
- A pending row that disappears before its booking arrives loses the user's edits (the booking
  comes in as a new row). Ambiguous matches (two pending rows of the same amount) behave the same.
