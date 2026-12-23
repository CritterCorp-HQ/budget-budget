# 0103 — Volatility of investment accounts and the range of the projection

- **Status:** Accepted
- **Date:** 2026-12-24

## Context

The projection of ADR 0031 is one deterministic line; for a depot the spread matters as much as
the expected return (BB-33). The value history consists of the user's balance adjustments and
imports, at irregular intervals.

## Decision

- **Historical volatility** is estimated from the returns between value updates (modified Dietz
  for payments in between) as for a random walk observed at irregular times:
  `σ² = Σ (xᵢ − μ·tᵢ)² / tᵢ / (n − 1)`, with `xᵢ` the log return, `tᵢ` the years and
  `μ = Σx / Σt`. The app's own return bookings are not value updates. At least 12 periods covering
  a year.
- **Range:** Monte Carlo with lognormal returns, the expected return as the **median** growth, so
  the deterministic line stays the middle. Same savings, payments and days as the projection.
  1,000 paths with a fixed seed, so the numbers don't change between renders. Shown are the 10th,
  50th and 90th percentile.
- A fixed formula (lognormal quantiles) was not chosen: with savings and withdrawals the value
  depends on the path.
- Volatility and range are estimates, computed in floating point and rounded at the end: the one
  place where amounts are not exact integer arithmetic. They are never booked or stored.
- Computed in the web app like the projection; the server stores only the expected volatility and
  calculates the historical one.

## Consequences

- A thin value history gives a volatility that is too low or none; the screen says when there is
  none, and the expected volatility overrides it.
- Normal distributed log returns understate extreme years.
