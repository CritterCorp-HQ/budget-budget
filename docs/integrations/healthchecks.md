# Monitoring imports with Healthchecks

Requirement: [R7](../vision.md#hard-requirements).

[Healthchecks](https://healthchecks.io) (hosted or self-hosted) alerts you when a scheduled job
doesn't report in time or reports a failure. Budget Budget's importer reports every run through
the [Pings API](https://healthchecks.io/docs/http_api/).

Code: [`apps/server/src/integrations/healthchecks/healthchecks.ts`](../../apps/server/src/integrations/healthchecks/healthchecks.ts).

## Configuration (UI)

Per bank connection, an optional **ping URL**, e.g.

- `https://hc-ping.com/<uuid>`
- `https://hc-ping.com/<ping-key>/<slug>`
- `https://healthchecks.example.com/ping/<uuid>` (self-hosted)

The URL (http/https) is stored on the connection (`PATCH /api/budgets/:budgetId/bank/connections/:id`,
`healthcheckUrl`). The UI offers a **Send test ping** button
(`POST …/connections/:id/test-ping`): it sends a success ping with an explanatory body and shows
whether Healthchecks answered, so a wrong URL is noticed right away. Set the check's period in Healthchecks to match the
connection's sync schedule, with some grace time.

## What gets reported

| Event                               | Ping                  | Body                                                                                  |
| ----------------------------------- | --------------------- | ------------------------------------------------------------------------------------- |
| Run starts                          | `/start?rid=<run id>` | —                                                                                     |
| Run succeeded                       | `?rid=<run id>`       | summary: accounts, new transactions, balance differences                              |
| Run failed                          | `/fail?rid=<run id>`  | error; for expired consent: "Bank access expired — renew it in Budget Budget: <link>" |
| Run skipped because consent expired | `/fail?rid=<run id>`  | same as above, so you're alerted even though nothing ran                              |

`rid` lets Healthchecks pair start and finish to measure run time. Bodies are truncated to the
last 100 kB (Healthchecks' default limit).

With scheduler retries every attempt is its own run (own `rid`) and pings. Pinging never breaks an import: requests time out after 10 s and failures are only logged.

## Later

- **Management API** (`https://healthchecks.io/api/v3/`): with an API key, create and update
  checks automatically (name, period, grace) when a connection is set up, instead of copying ping
  URLs by hand.
- **Expiry warning**: optionally fail the check N days before bank access expires, for people who
  want the reminder in their usual alert channel.
