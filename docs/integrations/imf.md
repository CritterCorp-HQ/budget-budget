# IMF price indexes

Budget Budget compares investment and savings accounts with inflation using the consumer price
indexes of the [International Monetary Fund](https://data.imf.org/en/datasets/IMF.STA:CPI)
([ADR 0102](../adr/0102-imf-price-indexes-and-real-return.md)). Behaviour:
[investments.md](../domain/investments.md#inflation).

No key and no setup. `INFLATION_DATA_FETCH=false` turns fetching off.

## Requests

SDMX 2.1, `https://api.imf.org/external/sdmx/2.1/data/…`, with
`Accept: application/vnd.sdmx.data+csv;version=1.0.0`:

| What                       | Key                                    |
| -------------------------- | -------------------------------------- |
| A country                  | `CPI/DEU.CPI._T.IX.M` (or `.Q`)        |
| Euro area (HICP)           | `CPI/G163.HICP._T.IX.M`                |
| World and continents       | `CPI_WCA/G001.CPI._T.IX.M` (`U002`, …) |
| Latest month of all series | `CPI/.CPI._T.IX.M?lastNObservations=1` |

The CSV quotes long multi-line descriptions; only `COUNTRY`, `TIME_PERIOD` (`2026-M11`,
`2026-Q3`) and `OBS_VALUE` are read. An unknown series answers HTTP 200 without values. Old parts
of some series hold zeros.

## When

- Weekly (Mondays, pg-boss queue `inflation`): the overview and the series of every region that a
  budget with an open investment or savings account has chosen.
- Right away when a region is chosen, when a chosen region has never been fetched, and when the
  choice is opened without an overview.
- On failure three retries with growing delay, a log entry, then again the next week. There is no
  notification. Without any stored values the investment screen offers "Erneut versuchen".

## Source credit

"Source: International Monetary Fund", with a link to the dataset, at the real return and at the
region choice. See the ADR for the terms.
