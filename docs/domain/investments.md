# Investment and savings accounts

Every account of type `investment` or `savings` (on or off budget, with or without a bank
connection) has an investment screen: key figures, a projection, a simulator, the "Anlagedaten"
and, at the very bottom, the register. Decisions behind it:
[ADR 0031](../adr/0031-investment-return-model.md). The maths is pure and tested in
`packages/core/src/investment.ts`; projection and simulator run in the web app, the server stores
the terms, calculates the history and books the return.

Changing the type to something else keeps the stored terms but stops return booking and shows the
normal account screen; changing it back restores everything (and restarts the counting today). A
closed account keeps the screen without projection, simulator and return bookings.

## Contributions and gain

- **Contribution / withdrawal**: transfers from / to other accounts and the starting balance.
- **Gain / loss**: everything else (balance adjustments, return bookings, imported interest and
  dividends, fees, any non-transfer transaction).

## Returns

- **Expected return** (optional): effective, per year. The factor of a period is
  `(1 + r)^share − 1` with `share` in 30/360 years, so monthly, quarterly and yearly booking give
  the same result for the year.
- **Historical return**: money-weighted (XIRR), effective per year, over the whole history. Shown
  with at least 12 months of history, otherwise "Noch zu wenig Historie".
- **Used** for projection and simulator: the expected return, else the historical one, else the
  screen asks for an expected return ("Erwartete Rendite hinterlegen"). The header shows both and
  marks the one in use.

## Volatility

- **Historical volatility**: the standard deviation of the yearly log return, from the days on
  which the value was updated: any non-transfer booking except the app's own return bookings
  (balance adjustments, imported dividends, fees). Between two such days the return is the gain on
  the value before, payments weighted by the time they were in; periods of different length are
  weighted by their length. It needs 12 such periods covering a year, else "Noch zu wenig
  Wertstände". Values closer than 7 days count as one. Only as good as the value history: an
  account that is rarely updated, or only gets dividends, shows too little.
- **Expected volatility** (optional, 0 to 100 %, `expectedVolatility`): used instead of the
  historical one; 0 switches the range off.
- **Range**: with a volatility, 1,000 simulated paths ([ADR 0103](../adr/0103-volatility-and-projection-range.md))
  give a pessimistic (10th percentile), median and optimistic (90th) value around the expected
  path: lines in the chart, columns in the table, under the key figure and in the simulator (the
  scenario's range). For a target amount it is a span of dates ("nicht absehbar" where too few
  paths reach it within 50 years). The purchasing-power view converts the range like the path.

## Savings rate

`GET` / `PUT /api/workspaces/:workspaceId/accounts/:accountId/investment` (viewers read, editors write;
400 `not_an_investment` for other types). `GET` returns `terms` (or `null`), `today`, `closed`,
`bankLinked`, `balance` and `contributed` (everything dated up to today), `months` (cumulative
contributions and balance at each month's end since the first transaction), `historicalReturn`,
`accruedFrom` (where the return that is not booked yet starts) and `schedules` (as for loans).

Modes of `savingsMode`, switchable at any time:

1. `schedules`: the sum of all active monthly schedules that transfer into the account, on the day
   of the one that comes first; assumed to run indefinitely, end dates are ignored. Not selectable
   (409 `schedules_unavailable`) without a monthly schedule or with a non-monthly one. This is the
   default when such schedules exist; without terms the screen uses them too.
2. `fixed`: a monthly amount (0 allowed) on a day (default the 1st). Switching from 1 to 2 prefills
   the amount last computed.

### Yearly increase ("Dynamik")

An optional rate per year (0 to 100 %, default none) and the month it applies in (default
January), for both modes. From the savings date of that month on, the monthly amount is raised by
the rate, compounded year by year and rounded half up to the cent after each raise. Today's amount
already includes the current month, so the first raise is in the next such month.

It only changes the projection and the simulator: schedules are not edited, and a fixed amount
stays as entered until it is changed. The terms store `savingsGrowth` (millionths of a percent) and
`savingsGrowthMonth`; a `PUT` without them keeps what is stored.

## Plan target

Stored per account (`targetKind`), changeable at any time: `default` (rolling, the next 5 years),
`amount` (until the value reaches X; the date it is reached is the key figure, X is a line in the
chart; if never reached, a warning and the projection stops after 50 years) or `date` (a fixed
date, entered as a date or "in N Jahren", converted on save; the key figure is the value then). Once
the date has passed or the amount is reached, the screen says "Ziel erreicht am …", asks for a new
target and projects the default. The target has no effect on bookings or schedules.

## Return booking

Frequency (monthly, quarterly in January, April, July and October, yearly in January) and day
(default monthly on the 1st). **Automatic return booking**: on by default without a bank
connection, off with one; only books the **expected** return and is disabled while none is stored.
Amount = balance at the end of the day before the booking date × period factor, half up, nothing
for a balance ≤ 0 or a closed account. A booking is approved, payee "Rendite", memo "Rendite
10/2026 (5 % p.a.)" (quarters `Q4/2026`, years `2026`, named after the period's last day), income
category in an on-budget account, uncategorized in a tracking account; an icon marks it in the
register. It can be edited and deleted; a deleted one is not booked again. The first booking is on
the first booking date after the expected return was stored (or booking switched on, the type
restored, the account reopened), pro rata from that day, never retroactively. Missed dates are
caught up in order, each on the balance of its own previous day. The job runs with the scheduled
transactions and the interest booking of loans.

## Projection

Starts from today's balance (cleared or not) plus the return accrued since the last booking, which
goes into the first projected period. Simulated day by day in the order of real bookings: return on
the previous day's balance in the booking frequency, then the savings on their day, then one-off
payments (a withdrawal never takes more than there is).

- **Chart**: contributions and gain stacked (the total is the value), actual history and the
  projection (lighter, dashed), a "Heute" line, the target amount as a horizontal line.
- **Table**: period, contribution, gain, value; yearly shows sums per year and the value at the
  year's end.
- Chart or table, monthly or yearly are switchable (monthly up to a five-year horizon, else
  yearly); the choice is remembered per browser (`localStorage`).

## Simulator

Combinable inputs: a new monthly savings rate from a date (default the next savings date), a
one-off payment (negative = withdrawal) on a date (default today), a different return from today
and a different yearly increase (0 switches it off). A new savings rate is current in the month it
starts and is raised from then on. Output: with an end date or the default horizon the value and gain at the end and the
difference to the plan; with a target amount the date it is reached and the time saved or lost.
The scenario is drawn dashed in the chart and shown next to the plan in the table. Nothing is
saved or applied.

## Withdrawal plan

For investment and savings accounts that are not closed (ADR 0104). Every input acts at once;
editors can save them per account.

- **Monthly amount** (net, what should arrive) → how long the money lasts; or **duration** → the
  highest monthly amount that lasts that long.
- **First withdrawal:** a future date (default: the first of next month). Saving goes on until
  then as in the projection.
- **Return during withdrawal:** optional, else the return of the projection.
- **Raise with inflation** (default on): the amount is in today's money and grows once a year by
  the expected inflation.
- **Taxes:** equity, mixed or other fund, or interest (default by account type); church tax;
  saver's allowance per year; base interest rate for the Vorabpauschale.
- **Results:** value and gain at the start, total tax and payout, and per year what is paid out,
  the tax and what remains — in today's purchasing power if the projection is shown that way.

## Loan planner

The "comparison with investing" of the loan planner ([loans.md](loans.md)) can take its return
from an investment or savings account (the expected return, else the historical one).

## Inflation

The budget has one **expected inflation** per year (default 2 %, 0 to 100 %), edited by owners and
editors in the budget settings and linked from the investment screen.

A toggle **"Nominal / Heutige Kaufkraft"** (default nominal, remembered per browser) converts
everything derived from the projection: chart, table, the key figure "Wert am …" and the simulator
results. Balance, contributions and gain in the header stay nominal, and no date changes.

- Every contribution is converted from its own date to today's purchasing power; the gain is the
  rest of the real value. It only shows what exceeds inflation and can be negative.
- The history in the chart is converted with the price index of the budget's region: each
  contribution from its own date, each month's value from the month's end. Without a current index
  (no region, not loaded, outdated) the history is left out, and past contributions are converted
  with the expected rate where the index does not reach. For an account older than the data the
  chart starts with the data.

A **target amount** can be marked "In heutiger Kaufkraft" (default off). The day it is saved is the
price basis; it stays until the amount or the switch changes (`targetPriceBasis`). The target grows
from there with inflation, and "Ziel erreicht" compares with the amount carried forward to today:
"500.000 € (Kaufkraft Dezember 2026), heute 541.000 €". In the chart the target is a horizontal
line in the view it is meant in; in the other one a purchasing-power target rises (nominal view) or
a nominal target falls (purchasing-power view). Both views cross on the same date.

### Historical inflation and real return

Each budget has one **region** (IMF code): world, euro area (HICP), a continent or a country, or
"Keine". Budgets in euro start with Germany, others without one. Owners and editors change it in
the budget settings; countries with values from the last twelve months are offered.
Data and fetching: [imf.md](../integrations/imf.md),
[ADR 0102](../adr/0102-imf-price-indexes-and-real-return.md).

Below the historical return: "real 3,1 % · Inflation 2,4 % (Deutschland)", with an explanation
(money-weighted), how current the data is and the source. It does not depend on the toggle, and
like the historical return it needs twelve months of history. Projection and simulator keep using
the nominal return.

| Situation                       | What the screen shows                                                 |
| ------------------------------- | --------------------------------------------------------------------- |
| Latest months not published yet | the index is carried on at the expected rate, "Inflationsdaten bis …" |
| Data more than 12 months behind | no comparison, with the reason; the region is kept, with a warning    |
| Account older than the data     | no real return, "Inflationsdaten erst ab …"                           |
| No region                       | a link to choose one (nothing for viewers)                            |
| Nothing stored, fetching failed | "Inflationsdaten konnten nicht geladen werden", "Erneut versuchen"    |

The settings offer the average of the last 12 months and the last 10 years, rounded to 0.1
percentage points, to apply as expected inflation by click (not when outside 0 to 100 %).
Targets in purchasing power use the index as far as it reaches, then the expected rate, and are
recalculated every time: a new month, a revision or another region can reopen a reached target.

The maths is in `packages/core/src/inflation.ts`: rates are millionths of a percent, the price
ratio between two days is `(1 + r)^(days / 365)`, amounts are converted half up in integer
arithmetic.

## Out of scope

Taxes outside the withdrawal plan (projection, return and history are gross), individual securities and prices, inflation data via MCP, the World Bank as a source (BB-63).
