# Loan accounts

Every account of type `loan` (on or off budget, with or without a bank connection) has a loan
screen: key figures, a repayment projection, a planner, the loan terms and, at the very bottom,
the register. Decisions behind it: [ADR 0029](../adr/0029-loan-terms-and-interest-booking.md). The
maths is pure and tested in `packages/core/src/loan.ts`; the projection and the planner run in the
web app, the server stores the terms and books the interest.

A loan balance is negative (it is a debt). Money arrives through transfers and, where needed, the
balance adjustment ("Ausgleichsbuchung", in the account menu); the "new transaction" button on a
loan is therefore shown quietly. Without stored loan terms, the chart and planner are replaced by
a hint "Kreditdaten hinterlegen". A closed loan keeps the screen without projection, planner and
interest bookings. Changing the type away from `loan` keeps the terms but shows the normal
account screen and stops interest booking; changing it back restores everything.

## Loan terms

`GET` / `PUT /api/workspaces/:workspaceId/accounts/:accountId/loan` (viewers read, editors write; 400
`not_a_loan` for other account types). `GET` returns

- `terms` (or `null`): `interestRate` (millionths of a percent, 3.45 % = `3450000`), `ratePeriod`
  (`year` or `month`; a monthly rate counts twelve times), `bookingFrequency` (`monthly`,
  `quarterly`, `yearly`), `bookingDay` (1-31), `autoBooking`, `paymentMode`, `paymentAmount`,
  `paymentDay`, `accrualStart`;
- `today`, `closed`, `bankLinked`, `balance` (everything dated up to today, negative = debt) and
  `accruedFrom`, where the interest that is not booked yet starts counting;
- `schedules`: the monthly schedules that transfer into the loan (`monthly`, their `total` and the
  `day` of the first) and `otherCount`, the number of non-monthly ones.

`PUT` stores the whole set (the first `PUT` creates the terms). `autoBooking` may be left out: it
then defaults to on for an account without bank connection and off for a bank-linked one on the
first save, and stays as it is afterwards. Switching it on starts counting today.

**Payment mode**, switchable at any time:

1. `schedules` ("from scheduled payments"): the sum of all monthly schedules transferring into
   the loan (with a debt category, exactly the schedules in that category), on the day of the one
   that comes first. Assumed to run until the loan is paid off; end dates are ignored. Not
   selectable (409 `schedules_unavailable`) without a monthly schedule or if a non-monthly one
   (including a one-off) exists. If the schedules vanish later, the terms keep the mode and the
   screen warns that the projection has no payment.
2. `annuity`: a fixed monthly payment (`paymentAmount`, on `paymentDay`); the principal is the
   payment minus the interest.
3. `principal`: a fixed monthly principal (`paymentAmount`) plus the interest booked since the last
   payment.

Switching from mode 1 to 2 or 3 prefills the payment last computed (mode 3: that payment minus one
month of interest).

## Interest booking

Per booking, interest = debt at the end of the day before the booking date × rate × period share
in 30/360, in integer minor units rounded half up. Booking dates are monthly (every month),
quarterly (January, April, July, October) or yearly (January), on the booking day (default the
1st). A booking is approved, uncleared, uncategorized, payee "Zinsen", memo "Zinsen 10/2026
(3,45 % p.a.)" (quarters: `Q4/2026`, years: `2026`; the period named after its last day), and
carries an icon in the register (the transaction list has `interest: true`). It can be edited and
deleted; a deleted one is not booked again.

- No booking when the balance is not negative, or for a closed account. The period counts as done
  nevertheless.
- The first booking is on the first booking date after the terms were stored and counts pro rata
  from that day. Interest for earlier periods is never booked.
- Missed dates (server down) are caught up in order at the next run; each uses the balance of its
  own previous day, earlier bookings included (compounding).
- A rate change applies from the next booking on, for that whole period.
- Off by default for bank-linked accounts (the bank's import brings the interest; the rate is then
  only used for the projection).
- Switching booking on, making the account a loan again, and reopening it restart the counting
  today: the time before is not charged.

The job runs at server start, hourly in-process and in the daily pg-boss job, together with the
scheduled transactions. Our numbers will not match the bank to the cent; the difference is
corrected with balance adjustments.

## Projection

Starting from the debt today (all transactions up to today, cleared or not) plus the interest accrued
since the last booking (it goes into the first projected period), the loan is simulated day by day
in the order of real bookings: interest on the previous day's debt first, then the monthly payment,
then special repayments of the planner. The last payment is reduced to what is left. If the
payment does not cover the interest, the loan never ends: the screen warns and the projection
stops after 50 years.

- **Key figures** (header): remaining term, expected payoff month, remaining interest and
  remaining payments of the projection.
- **Chart**: stacked bars for interest and principal (principal = payment − interest) per period,
  the remaining debt as a line on its own second axis (`@mantine/charts`).
- **Table**: period, payment, interest, principal, remaining debt; yearly shows sums per year and
  the debt at the year's end.
- Chart or table, monthly or yearly are switchable; monthly up to a remaining term of five years
  and yearly beyond is the default until the user chooses; the choice is remembered per browser
  (`localStorage`).

## Planner

Inputs: a one-off special repayment (amount, date, default today) and/or a new monthly payment
(modes 1 and 2) or new monthly principal (mode 3), combinable. Output: new remaining term and
payoff date, total interest and the savings. The scenario is drawn dashed in the same chart and
shown next to the current plan in the table. Nothing is saved or applied.

**Compared with investing** (optional; return per year and tax on gains, the latter prefilled with
26,375 %, without church tax and without the saver's allowance), compared at the **original
payoff date**, month by month with monthly compounding, tax on the gain at the end. On every date
the plan that pays less has the difference left over: option A (repay) invests what it no longer
has to pay after its earlier payoff, option B (invest) invests the special repayment (or the
monthly extra). The result is a sentence ("Sondertilgung lohnt sich: +1.234 € zum Januar 2041")
and a small chart of both options after tax. Not available if either plan never ends.

## Out of scope

Fixed-rate periods and follow-up financing, special repayment limits and a rate history
(BB-25).
