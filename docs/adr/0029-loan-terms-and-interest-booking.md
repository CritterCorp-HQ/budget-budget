# 0029 — Loan terms and automatic interest booking

- **Status:** Accepted
- **Date:** 2026-12-12

## Context

A loan is a tracking account whose payments arrive as transfers, usually through its debt
category ([ADR 0012](0012-transfers.md), [ADR 0020](0020-debt-categories.md)) and recurring
transfers ([ADR 0013](0013-scheduled-transactions.md)). The interest, however, had to be entered
by hand, and nothing showed how long the loan will still run, what it still costs or whether a
special repayment pays off. The owner wants a loan screen with the terms, interest booked
automatically, a projection and a planner (BB-26). The behaviour is specified in
[docs/domain/loans.md](../domain/loans.md); this ADR records the decisions that are hard to
reverse: what is stored and how interest is computed and booked.

## Decision

- **Loan terms** are a table `loan_terms`, 1:1 to the account (primary key `account_id`, cascade).
  Every account of type `loan` may have them, on or off budget, linked to a bank or not; the type
  alone decides. Changing the type away from `loan` keeps the row but stops booking and shows the
  normal account screen; changing it back restores it. Only one current set of terms exists, no
  history: a changed rate applies from the next booking on.
- **Rates are integers**, in millionths of a percent (3.45 % = `3450000`), 0 to 100 %. A rate
  "per month" is stored as typed (with `rate_period = month`) and counts twelve times (nominal,
  no compounding). No floats touch an amount: interest is computed with exact integer (BigInt)
  arithmetic in `packages/core/src/loan.ts` and rounded **half up** to the minor unit.
- **30/360.** A full month is 1/12 of the yearly rate, a quarter 3/12, a year 1. Regular periods
  (between two regular booking dates) are counted in whole months; a period that does not start on
  a regular booking date (the first one, or after the booking day was changed) is counted with
  30E/360 days (31st and the end of February count as the 30th). The interest base is the
  balance at the end of the day before the booking date, so bookings on the booking date count for
  the next period. The numbers never match the bank to the cent; the difference is corrected with
  a balance adjustment, by design.
- **Booking dates** are calendar aligned: monthly in every month, quarterly in January, April, July
  and October, yearly in January, on a day 1-31 (clamped to the month's length). The default is
  monthly on the 1st.
- **Automatic booking** is a toggle (`auto_booking`), on by default for accounts without a bank
  connection and off for bank-linked ones (the import brings the interest; the rate is then only
  used for the projection).
- **An interest booking** is a transaction in the loan account: negative (the debt grows),
  approved, uncleared, uncategorized (also in an on-budget loan: the user may categorize it; it is
  not routed through the debt category, which stays for payments), payee "Zinsen" (created per
  budget when needed, German like the other generated texts) and a memo such as
  "Zinsen 10/2026 (3,45 % p.a.)" with the period in the month, quarter (`Q4/2026`) or year of its
  last day. It can be edited and deleted.
- **Booked periods** live in a table `loan_interest_bookings` (`account_id`, `booking_date`,
  unique per pair; `transaction_id` with `ON DELETE SET NULL`). A row exists for every booking date
  that was dealt with, also when nothing was due (the balance was 0 or not negative, or the
  interest rounded to zero) and when the user deleted the transaction afterwards. That makes the
  job **idempotent** and keeps deleted bookings deleted, and it tells the register which
  transactions are interest bookings (`interest` in the transaction list), so `transactions` needs
  no new column.
- **The first period** starts on `loan_terms.accrual_start`, the day the terms were stored, so the
  first booking (on the first booking date after it) is pro rata and nothing is booked
  retroactively for periods the bank already settled. `accrual_start` moves forward to today (never
  back) when automatic booking is switched on, when the account becomes a loan again or is
  reopened. Booking starts from the later of the last booked date and `accrual_start`.
- **Where it runs.** `bookDueInterest` (`apps/server/src/loans/booking.ts`) runs where scheduled
  transactions are entered ([ADR 0013](0013-scheduled-transactions.md)): in `materializeAll` at
  server start and in the hourly in-process timer, and in the pg-boss job that enters due
  schedules after midnight. Each run catches up all due booking dates in order, each on the balance
  of its own previous day. It locks the account row (`FOR UPDATE`), so concurrent runs book a date
  once. No booking for closed accounts, accounts that are not of type `loan`, or when the balance is
  not negative.
- **Payments for the projection** come from one of three modes (stored in `payment_mode`): the sum
  of all monthly schedules that transfer into the loan (an inflow in the loan's own register or an
  outflow of another account with the loan as target; only available when there is at least one
  and no non-monthly one; the day is the day of the schedule that comes first; end dates are
  ignored), a fixed monthly payment (annuity) or a fixed monthly principal plus interest. The
  projection and the planner are computed in the web app on top of `packages/core` from the data the
  server returns (`GET …/accounts/:id/loan`); nothing of them is stored.
- **Changes are additive**: migration 0023 creates the two tables and three enums; no existing
  data is touched, so existing accounts are unchanged until terms are entered.

## Consequences

- Interest is booked as a plain transaction with a payee and a memo, so reports, search, tags and
  reconciliation treat it like any other transaction, and an edited amount stays as edited.
- A deleted booking stays deleted, but there is no way to "re-book" a period except entering the
  interest by hand; the row in `loan_interest_bookings` can only be removed by deleting the account.
- A rate change cannot be backdated (no rate history; BB-25 may add one), and the booking of a
  period always uses the rate at the time of booking.
- A bank-linked loan that turns the toggle on starts counting from that day, which can double
  interest the bank also brings; the toggle is off by default for exactly that reason.
- The loan balance for the projection includes everything dated up to today, cleared or not; future
  dated transactions do not count.
- The interest bookings are uncategorized: on an on-budget loan they show up as needing a category
  in the review until the user assigns one. Whether they should be routed through the debt
  category automatically can be decided later without a data change.
