# 0031 — Investment and savings accounts: return model and automatic return booking

- **Status:** Accepted
- **Date:** 2026-12-14

## Context

An investment or savings account was a plain register: nothing showed what the money has earned,
what it will be worth in a few years or when a target amount is reached, and interest on a savings
account had to be entered by hand. BB-30 adds a screen for these accounts, the counterpart of the
loan screen ([ADR 0029](0029-loan-terms-and-interest-booking.md)). The behaviour is specified in
[docs/domain/investments.md](../domain/investments.md); this ADR records the decisions that are
hard to reverse: what counts as contribution or gain, what is stored and how returns are computed
and booked.

## Decision

- **Contribution or gain.** Every change of the balance is one or the other. Contributions and
  withdrawals are transfers ([ADR 0012](0012-transfers.md)) and the starting balance transaction;
  everything else is gain or loss: balance adjustments, return bookings, imported interest and
  dividends, fees. Nothing new is stored for this: the classification is derived from
  `transfer_transaction_id` and `starting_balance`. Updating a depot's value with a balance
  adjustment therefore books the difference as gain or loss.
- **Investment terms** are a table `investment_terms`, 1:1 to the account (primary key
  `account_id`, cascade), for accounts of type `investment` or `savings`, on or off budget, linked
  to a bank or not; the type alone decides. Changing the type away keeps the row but stops booking
  and shows the normal account screen. There is one current set of terms, no history.
- **Rates are effective.** The expected return is an _effective_ annual rate, stored as an integer
  in millionths of a percent (5 % = `5000000`), 0 to 100 %, optional. There is no "per month"
  option. The factor of a period of `days` 30/360 days is `(1 + r)^(days / 360) − 1`, so the
  booking frequency does not change the yearly result. The fractional power is computed once per
  period in double precision and scaled to an integer (1e-15); the amount is multiplied with it in
  exact BigInt arithmetic and rounded **half up** to the minor unit. No float touches an amount.
- **Historical return** is the money-weighted return (XIRR) over the whole history, an effective
  rate per year found by bisection (actual days / 365): contributions and withdrawals are the cash
  flows, today's balance (everything dated up to today) the final value. It is only shown with at
  least 12 months of history. It is computed by the server on every read; nothing is stored.
- **Return used for projection and simulator:** the expected return if set, else the historical
  one, else none (the screen asks for an expected return).
- **Savings rate** comes from one of two modes (`savings_mode`): the sum of the monthly schedules
  that transfer into the account (same detection as the loan's payments, shared in
  `accounts/transfer-schedules.ts`; not selectable without a monthly schedule or with a
  non-monthly one) or a fixed monthly amount on a day (0 allowed).
- **Plan target** (`target_kind`: `default`, `amount`, `date`, with `target_amount` /
  `target_date`) is stored per account and only decides how far the projection runs. A "in N years"
  input is converted to a date when saved. A reached amount or a passed date makes the screen fall
  back to the default five years; nothing is booked or scheduled because of it.
- **Automatic return booking** is a toggle (`auto_booking`), on by default without a bank
  connection and off for bank-linked accounts, and only effective while an expected return is
  stored (never the historical one: it moves around too much). Booking dates, the first period
  (`accrual_start`, pro rata, never retroactive), catching up in order, locking the account row and
  the idempotence through a booked-periods table (`investment_return_bookings`, `ON DELETE SET NULL`
  on the transaction, so a deleted booking is not recreated) work exactly as for loans. The
  amount is the balance at the end of the day before the booking date × the period factor; nothing
  is booked for a balance ≤ 0 or a closed account.
- **A return booking** is an approved transaction, payee "Rendite" (created per budget when
  needed), memo "Rendite 10/2026 (5 % p.a.)", positive. In an on-budget account it gets the income
  category (like the balance adjustment, as money to assign), in a tracking account it stays
  uncategorized. The transaction list marks it with `returnBooking: true`.
- **Where it runs.** `bookDueReturns` (`apps/server/src/investments/booking.ts`) runs next to
  `bookDueInterest`: in `materializeAll` at server start and in the hourly timer, and in the
  pg-boss job after midnight.
- **Changes are additive**: migration 0024 creates two tables and three enums; no existing data
  is touched, so accounts are unchanged until terms are entered.

## Consequences

- For a depot the bookings are an estimate by design; the real value is corrected with a balance
  adjustment from time to time, and the difference flows into the historical return.
- A transfer between two investment accounts counts as contribution in one and withdrawal in the
  other, which is right for each account and wrong for "my wealth". Reports do not use it.
- The projection and the simulator are computed in the web app on top of `packages/core` from what
  the server returns (`GET …/accounts/:id/investment`); nothing of them is stored.
- Taxes (Abgeltungsteuer, Teilfreistellung, Vorabpauschale) are not modelled: everything is gross.
- The comparison with investing in the loan planner (ADR 0029) can take its return from such an
  account; it treats the value as a nominal rate compounded monthly, so it is slightly lower than
  the effective rate it was given.
