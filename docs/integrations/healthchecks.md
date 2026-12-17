# Monitoring imports with Healthchecks

Requirement: [R7](../vision.md#hard-requirements).

[Healthchecks](https://healthchecks.io) (hosted or self-hosted) alerts you when a scheduled job
doesn't report in time or reports a failure. Budget Budget's importer reports every run through
the [Pings API](https://healthchecks.io/docs/http_api/).

Code: [`apps/server/src/integrations/healthchecks/`](../../apps/server/src/integrations/healthchecks/)
(`healthchecks.ts` pinger, `network-guard.ts` address rules, `transport.ts` DNS and HTTP) and
[`system/healthchecks-allowlist.ts`](../../apps/server/src/system/healthchecks-allowlist.ts).

## Configuration (UI)

Per bank connection, an optional **ping URL**, e.g.

- `https://hc-ping.com/<uuid>`
- `https://hc-ping.com/<ping-key>/<slug>`
- `https://healthchecks.example.com/ping/<uuid>` (self-hosted)

The URL (http/https) is stored on the connection (`PATCH /api/workspaces/:workspaceId/bank/connections/:id`,
`healthcheckUrl`). It has to point to a **public address**; a self-hosted Healthchecks in your own
network must be allowed first, see [SSRF protection](#ssrf-protection). The UI offers a **Send
test ping** button (`POST …/connections/:id/test-ping`): it sends a success ping with an
explanatory body and tells you whether it arrived (`ok`), did not (`failed`) or was not sent
because the address is not allowed (`rejected`), so a wrong URL is noticed right away. Set the
check's period in Healthchecks to match the connection's sync schedule, with some grace time.

The URL contains the check's secret (anyone who has it can report the check as up or down), so
only editors and owners of the budget get it from the API and see it in the UI. Viewers only learn
that a ping URL is set (`healthcheckConfigured`). It is not logged or put into error messages.

## What gets reported

| Event                               | Ping                  | Body                                                                                            |
| ----------------------------------- | --------------------- | ----------------------------------------------------------------------------------------------- |
| Run starts                          | `/start?rid=<run id>` | —                                                                                               |
| Run succeeded                       | `?rid=<run id>`       | counts of accounts, new transactions and matches (no account names)                             |
| Run failed                          | `/fail?rid=<run id>`  | Generic failure; for expired consent: "Bank access expired — renew it in Budget Budget: <link>" |
| Run skipped because consent expired | `/fail?rid=<run id>`  | same as above, so you're alerted even though nothing ran                                        |

`rid` lets Healthchecks pair start and finish to measure run time. Bodies are truncated to the
last 100 kB (Healthchecks' default limit).

With scheduler retries every attempt is its own run (own `rid`) and pings. Pinging never breaks an import: requests time out after 10 s and failures are only logged (outcome, HTTP status or error code, connection id; never the URL).

## SSRF protection

The ping URL is typed in by any editor of any budget, and the server sends a request to it on
every sync. Without precautions that would turn the server into a pivot into the network behind it
(router UIs, Home Assistant webhooks, cloud metadata services, other containers), see BB-16.

**What is allowed.** A ping may only go to a **public address**. These are refused, on save and
before every ping:

- loopback (`127.0.0.0/8`, `::1`), private (`10/8`, `172.16/12`, `192.168/16`), CGNAT
  (`100.64/10`), unique-local (`fc00::/7`) and other special-purpose ranges (documentation,
  benchmarking, `2001::/23`, anything outside `2000::/3`);
- link-local (`169.254/16` incl. the cloud metadata address, `fe80::/10`), unspecified
  (`0.0.0.0/8`, `::`), multicast and reserved/broadcast (`224/4`, `240/4`, `ff00::/8`);
- IPv6 forms that embed an IPv4 address (IPv4-mapped `::ffff:127.0.0.1`, IPv4-compatible,
  NAT64 `64:ff9b::/96`, 6to4 `2002::/16`) are judged by the embedded IPv4 address;
- numeric, octal and hex IPv4 shorthand (`http://2130706433/`, `http://0x7f.1/`,
  `http://0177.0.0.1/`, `http://127.1/`): the URL parser turns them into the dotted quad, which
  is then judged like any other address;
- single-label host names (`localhost`, Compose service names like `updater` or `db`) and names
  under non-public top-level names (`.local`, `.internal`, `.lan`, `.home.arpa`, …);
- other schemes than http/https, and URLs with credentials (`user:pass@host`).

**When it is checked.** On save (`PATCH …/connections/:id`: `400 healthcheck_url_not_allowed`),
and again before **every** ping (sync and test ping): DNS and the allowlist can change after
saving, and URLs saved before this check existed are covered too. A host name is resolved and
**all** addresses DNS returns must be allowed. At ping time the check happens inside the
connection itself: the socket's `lookup` hook validates the resolved addresses and the connection
goes to exactly one of those, so there is no gap between "check" and "connect" for DNS rebinding
to slip through (`transport.ts`, `node:http(s)` with a custom `lookup`). IP addresses in the URL
are checked up front, there is no DNS to race.

**Redirects** are never followed: any 3xx answer is a failure. An allowed host cannot be used to
bounce the server to a forbidden one. The response body is never read (the connection is dropped
after the status line), requests have a hard deadline of 10 s and use a fresh connection each
(no keep-alive reuse).

**What leaks.** The test ping answers only `ok`, `failed` or `rejected`, with HTTP 200 in all
cases; no status codes, error texts, host names or ports. A _failed_ test ping always takes the
full 10 s, whatever went wrong (refused, silent, 404, 500), so timing does not tell either. A
host name that does not resolve counts as `rejected`/`healthcheck_url_not_allowed`, like one that
resolves to a private address, so the answer does not reveal whether an internal name exists.

### Allowlist for self-hosted Healthchecks

A Healthchecks in your own network is a legitimate use. The **instance owner** (not budget owners
or editors) allows it on the **System** page under "Healthchecks im lokalen Netz"
(`GET/POST /api/admin/healthchecks/allowlist`, `DELETE …/:id`; table `healthcheck_allowlist`).
There are two kinds of entries:

| Entry                                                                      | Matches                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Host name**: `healthchecks.home.lan`, `hc`                               | The host of a ping URL, exactly (case-insensitive, trailing dot ignored; no wildcards, no ports, no paths). The name may be a single label and may resolve to any _private_ address. It does not lift the ban on link-local/multicast ones. |
| **IP address or CIDR range**: `192.168.1.20`, `192.168.1.0/24`, `fd00::/8` | A ping URL whose host is such an address, or a name that resolves only to public addresses and addresses inside an entry. Does not allow single-label names (use a host entry for those).                                                   |

Rules for entries: IPv6 notations of IPv4 addresses are refused (enter the IPv4 form), and a
range must be private from its first to its last address, so `0.0.0.0/0`, `10.0.0.0/7` or
`8.8.8.8` are refused, and so are link-local, multicast and reserved ranges: those can never be
allowed. Entries are normalized when saved (host names lowercase, ranges with host bits cleared),
unique, and limited to 100.

Entries apply to **all** budgets of the instance and to the next ping; removing one stops pings
to it immediately. An entry names a host, not a port: anybody who may edit a bank connection can
send pings (POST, with the sync summary as body) to any port of an allowed host and learns only
`ok`/`failed`/`rejected`. Keep entries narrow: a single address or host rather than your whole
LAN. Allowing a host name trusts whoever controls its DNS.

### Testing

Everything above is tested without network: `network-guard.test.ts` (address classes, parsing,
allowlist matching), `healthchecks.test.ts` (pinger with an injected transport and resolver, incl.
rebinding), `transport.test.ts` (the real transport against a throw-away server on the loopback
interface: redirects, endless bodies, deadlines, connect-time check) and the route tests.

## Later

- **Management API** (`https://healthchecks.io/api/v3/`): with an API key, create and update
  checks automatically (name, period, grace) when a connection is set up, instead of copying ping
  URLs by hand.
- **Expiry warning**: optionally fail the check N days before bank access expires, for people who
  want the reminder in their usual alert channel.
