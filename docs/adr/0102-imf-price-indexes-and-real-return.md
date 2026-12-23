# 0102 — Historical inflation: IMF price indexes and the real return

- **Status:** Accepted
- **Date:** 2026-12-24

## Context

BB-32 compares investment and savings accounts with inflation. The expected rate is typed in
(BB-61); the past needs a price index for the country a budget lives in. Nothing must be entered
by hand, and the app is self-hosted: every installation fetches for itself.

## Decision

- **Source:** the IMF's consumer price indexes over its SDMX API (no key): the national CPI per
  country, the HICP for the euro area and the `CPI_WCA` aggregates for the world and continents.
  The IMF's terms allow this use in a self-hosted, non-commercial app when the IMF is credited as
  the source. Credit is shown at the real return and at the region choice, each with a link to the
  dataset, and in the README. **A commercial version needs further investigation first:** the
  terms are not clear on whether such redistribution needs permission. The World Bank as an
  alternative is BB-63.
- **Fetching** can be turned off (`INFLATION_DATA_FETCH=false`); stored values stay in use. The
  IMF sees the server's address and the requested regions, nothing about a user.
- **Storage:** once per installation, in `price_index`, `price_series` and `price_overview`, which
  belong to no workspace (public data, the same for everyone, an exception to ADR 0027). Only the
  regions of budgets with an open investment or savings account are fetched, weekly and when a
  region is chosen. A series is always replaced as a whole, because offices revise values and
  change the base year. An empty answer, one with far fewer values than stored or a failed request
  changes nothing. No IMF data is in the repository or the image.
- **From values to days:** a monthly value stands for the 15th of its month, a quarterly one for
  the 15th of the quarter's middle month; in between the index is interpolated geometrically by
  day and outside of it moves at the budget's expected rate. A country is fetched monthly or
  quarterly, whichever reaches further back and is up to date; never mixed. Gaps of up to twelve
  months are bridged, after a longer one the series starts behind it. Zeros are gaps.
- **Real return:** money-weighted. Every contribution and withdrawal is converted to today's
  purchasing power and the XIRR of those flows (ADR 0031) is computed. The inflation shown is
  derived, `(1 + nominal) / (1 + real) − 1`, so that the three numbers fit together.
- **Nothing is frozen:** targets in purchasing power are recalculated from the stored price basis
  every time, so revisions or another region can move them.

## Consequences

- A new dependency on a third party's API and format; if it changes, stored values stay and the
  comparison ages until it is left out after twelve months.
- The first outgoing request that is on by default besides the breached-password check.
- Regions are rough averages; single countries differ a lot, which the UI says.
