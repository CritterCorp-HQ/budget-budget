# Bank import via Enable Banking

Requirements: [R1, R2](../vision.md#hard-requirements). Decision:
[ADR 0005](../adr/0005-enable-banking-bring-your-own-application.md).

Enable Banking is a PSD2 aggregator. In **restricted production mode** an application can only
read accounts that its owner linked ("whitelisted") in the Enable Banking control panel — and that
mode is free. This is what Firefly III's data importer and Actual Budget use for private
self-hosting. Every Budget Budget installation therefore uses **its own** Enable Banking
application.

References:

- API reference: <https://enablebanking.com/docs/api/reference/>
- Restricted mode / linked accounts: <https://enablebanking.com/docs/api/linked-accounts/>
- Firefly III's implementation (AGPL, for reference only — don't copy code):
  <https://github.com/firefly-iii/data-importer/tree/main/app/Services/EnableBanking>
- Actual Budget's setup guide: <https://actualbudget.org/docs/advanced/bank-sync/enable-banking>

Code: [`apps/server/src/integrations/enable-banking/`](../../apps/server/src/integrations/enable-banking/).

## Concepts

| Enable Banking                                           | Budget Budget                                |
| -------------------------------------------------------- | -------------------------------------------- |
| Application (ID + RSA key pair)                          | `bank_provider_credentials` (one per budget) |
| ASPSP (a bank, identified by name + country)             | `bank_connections.aspsp_name/aspsp_country`  |
| Session (result of an authorization, valid until a date) | `bank_connections.session_id/valid_until`    |
| Account `uid` within a session                           | `bank_accounts.remote_uid`                   |

## API basics

- Base URL `https://api.enablebanking.com`.
- Every request carries `Authorization: Bearer <JWT>`, an RS256 JWT signed with the application's
  private key. Header: `kid` = application ID. Claims: `iss: "enablebanking.com"`,
  `aud: "api.enablebanking.com"`, `iat`, `exp` (max. 24 h). Implemented in `jwt.ts`.
- Endpoints we use: `GET /application` (credential check), `GET /aspsps?country=…`, `POST /auth`, `POST /sessions`,
  `DELETE /sessions/{id}`, `GET /accounts/{uid}/balances`,
  `GET /accounts/{uid}/transactions?date_from=…&continuation_key=…`. Implemented in `client.ts`.

## Setup flow (UI)

A wizard under _Settings → Bank import_, written for people who have never seen Enable Banking:

1. **Create the application.** Numbered text with links, no screenshots: sign up at
   enablebanking.com, _Control panel → API applications → Register new application_, environment
   **Production**, add the redirect URL shown in the wizard (`{APP_URL}/api/bank/callback`, copy
   button), let the browser generate and download the private key.
2. **Enter credentials.** Application ID plus the `.pem` (file upload, read in the browser, or
   paste). On submit the server validates and stores them (see below).
3. **Activate restricted mode.** In the control panel, _Activate by linking accounts_ and link
   your own accounts. The wizard explains that only linked accounts will be readable, so a
   partner's accounts must be linked as well.

Once configured, the wizard is replaced by a card (application ID, "since", **Replace** reopens
step 2, **Remove**). Only budget owners see the wizard; other members get a read-only status.

### Credentials API

`/api/workspaces/:workspaceId/bank/credentials` (code: `apps/server/src/bank/credentials-routes.ts`):

- `GET` (viewer+): `{ credentials: { applicationId, createdAt, updatedAt } | null, redirectUrl }`.
  The key is never returned.
- `PUT` (owner) `{ applicationId, privateKeyPem }`. Validation, in order:
  1. The PEM must parse as an RSA private key, else `400 invalid_key`.
  2. We sign a JWT and call `GET /application`. An API answer below 500 (401/403/404, …) means
     `422 credentials_rejected` with the API's message; 5xx or network errors mean
     `502 provider_unreachable`. Nothing is stored in either case.
  3. The key is sealed with `SecretBox` and upserted (one row per budget).

  The response carries the application details and `warnings` (never failures):
  `redirect_url_missing` (our callback URL isn't in `redirect_urls`), `not_production`,
  `inactive`.
- `DELETE` (owner): `409 has_connections` while `bank_connections` exist, else `204`.

Then, per bank:

4. **Add bank connection.** Pick country and bank (`GET /aspsps`, searchable, with logos).
5. **Authorize.** `POST /auth` with `valid_until` = the bank's `maximum_consent_validity` (capped
   at what the user picks), `state` = random value stored in `pending_auth_state`, and our redirect
   URL. The browser goes to the bank and comes back to `/api/bank/callback?code=…&state=…`.
6. **Create session.** Look up the connection by `state`, `POST /sessions` with the `code`, store
   `session_id` and `valid_until`, clear `pending_auth_state`.
7. **Map accounts.** For each returned account: map to an existing account, create a new one
   (prefilled name, type, currency), or ignore. Pick the import start date (suggested: today −
   30 days if the account already has transactions, else as far back as the bank delivers).
8. **Schedule and monitoring** per connection: sync off / 1× / 2× (default) / 4× daily, optional
   Healthchecks ping URL with a test ping.

### Connections API

Code: `apps/server/src/bank/connections-routes.ts`. All under `/api/workspaces/:workspaceId/bank` unless
noted; "editor" includes owners.

| Endpoint                                                                                                        | Role    | Purpose                                                                                                                                                                                              |
| --------------------------------------------------------------------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /aspsps?country=DE`                                                                                        | editor  | Banks (name, country, logo, `maximumConsentValidityDays`). `409 no_credentials` without an application.                                                                                              |
| `GET /connections`                                                                                              | viewer  | Connections with status, `validUntil`, `daysRemaining`, `syncSchedule`, `healthcheckUrl` (editors only, `null` for viewers), `healthcheckConfigured`, `lastSyncedAt`, `lastError` and bank accounts. |
| `POST /connections` `{ aspspName, aspspCountry, validityDays? }` (default: the bank's maximum consent validity) | editor  | Creates the row (`pending_authorization`), stores a random `state`, calls `POST /auth`; returns `{ url, connectionId }`.                                                                             |
| `POST /connections/:id/reauthorize`                                                                             | editor  | Same for an existing row; returns `{ url }`.                                                                                                                                                         |
| `PUT /connections/:id/accounts/:bankAccountId`                                                                  | editor  | `{ accountId \| null }` maps/unmaps, `{ create: { name, type, onBudget? } }` creates an account (budget currency); optional `importFrom`.                                                            |
| `PATCH /connections/:id`                                                                                        | editor  | `syncSchedule`, `healthcheckUrl` (http/https or `null`; `400 healthcheck_url_not_allowed` / `healthcheck_url_invalid`, see [Healthchecks](healthchecks.md#ssrf-protection)).                         |
| `POST /connections/:id/test-ping`                                                                               | editor  | Sends a test ping to the Healthchecks URL; always `200 { result: "ok" \| "failed" \| "rejected" }`.                                                                                                  |
| `DELETE /connections/:id`                                                                                       | editor  | Deletes the session at the bank (errors ignored) and the row; mapped accounts stay as manual accounts.                                                                                               |
| `GET /attention`                                                                                                | viewer  | Connections expiring within 14 days or `expired`/`revoked`/`error`, for the banner.                                                                                                                  |
| `GET /api/bank/callback?code&state` (or `error`)                                                                | session | Return URL of the bank flow (not budget-scoped).                                                                                                                                                     |

Details:

- `valid_until` = now + min(bank's `maximum_consent_validity` (seconds), requested days, default 90).
- The callback needs the user's session cookie (the browser returns logged in). The `state` is
  looked up among connections of budgets where the user is at least editor; an unknown state or
  missing rights just redirects to `/`. The state is single use. On success the connection becomes
  `active`; the user lands on `/workspaces/<id>/bank?connection=<id>`. On `error` or a rejected
  session the redirect carries `bankError=<reason>`; a link that never completed is deleted, a
  renewal keeps its old session and status.
- An `active` connection whose `valid_until` has passed is reported as `expired` even before a sync
  notices.
- Mapping rules: the account must belong to the budget (`400 invalid_reference`), be open
  (`409 account_closed`) and not be mapped to another bank account (`409 already_mapped`).
  Without an explicit `importFrom`, a changed mapping gets the suggestion (today − 30 days if the
  account has transactions, else none = as far back as the bank delivers); the GET returns it as
  `suggestedImportFrom`.

The redirect is performed by the user's browser, so `APP_URL` only has to be reachable from that
browser, not from the internet. _To verify: whether Enable Banking accepts non-HTTPS redirect
URLs (e.g. `http://192.168.x.x`) in production._ (The owner's installation uses HTTPS.)

## Re-authorization

PSD2 consents expire (typically 90–180 days, bank-specific). Re-authorizing must be a one-click
affair in the UI:

- The connection list is one compact row per connection: bank, its bank accounts, the Budget
  Budget account each is mapped to, last import (time plus "successful"/"failed", the error in a
  tooltip) and the days of access left (or the status when it is not active), with an **import
  now** button and a **Renew** button right in the row. **Import all now** above the list syncs
  every connection one after another and reports "n of m imported". Connections that are not
  `active` or have no mapped bank account are skipped there and have their row button disabled. Clicking the row unfolds the
  configuration (mapping, import cut-off, schedule, Healthchecks, sync now, remove) and the last
  three import runs; the full log (latest 20 runs) opens in a dialog from there.
- From 14 days before expiry, a banner on the budget screen says which bank needs attention, with
  a **Renew access** button.
- After expiry (or when the bank revokes consent and the API answers with an auth error), the
  connection becomes `expired`, scheduled imports for it stop, and the Healthchecks check fails
  with a clear message.
- **Renew access** runs steps 5–6 again for the **same** `bank_connections` row. Afterwards:
  - Accounts from the new session are matched to existing `bank_accounts` by `remote_uid`, falling
    back to IBAN (uids may change between sessions). Mappings and import cut-offs are kept.
  - New accounts appear for mapping; vanished ones are flagged, not deleted.
  - The old session is deleted (`DELETE /sessions/{id}`).
  - An import runs immediately to close the gap (`trigger = reauthorization`; hooked up together
    with the sync engine).
  - A cancelled or failed renewal changes nothing: the old session stays until it expires.

## Sync

Runs as a scheduled job per connection (see [ADR 0006](../adr/0006-single-process-api-and-importer.md)).

1. Skip if the connection isn't `active` or `valid_until` has passed (mark `expired`).
2. Ping Healthchecks `/start` (if configured). Enter the budget's due scheduled transactions
   ([ADR 0013](../adr/0013-scheduled-transactions.md)), so that an import on the due day finds them.
3. For each mapped bank account, fetch transactions from
   `max(import_from, last booked date − overlap window)` following continuation keys, and the
   balance.
4. Map each transaction:
   - amount: `transaction_amount.amount` is unsigned; negate for `credit_debit_indicator = DBIT`.
     Parse with `parseDecimal` (no floats).
   - date: `booking_date`, falling back to `value_date`, then `transaction_date`.
   - payee: `creditor.name` for outflows, `debtor.name` for inflows; memo = the readable
     purpose parsed from `remittance_information` (else `note`), see
     [Readable bank texts](#readable-bank-texts). The full text is kept as the _remittance_.
   - `import_id`: `entry_reference`, else `transaction_id`, else a hash of
     date + amount + counterparty + the full remittance text. (Firefly found `transaction_id` often empty.)
   - `status = BOOK` and `PDNG` (pending) are imported, everything else is skipped. Pending
     entries are requested explicitly (`transaction_status=PDNG`) in addition to the normal feed,
     because banks differ in whether they return them unasked; see
     [Pending transactions](#pending-transactions).
5. Skip import ids in `ignored_imports`; match against hand-entered and scheduled transactions
   (transfer halves included, [ADR 0012](../adr/0012-transfers.md)) and against the next
   occurrences of schedules that are due within the next 10 days (the bank booked early);
   apply
   payee/category rules, then the payee's remembered category; insert unapproved with
   `ON CONFLICT (account_id, import_id) DO NOTHING`
   ([ADR 0011](../adr/0011-imported-transactions.md)).
6. Store the bank balance on `bank_accounts`; the UI shows differences with a one-click balance
   adjustment.
7. Write `import_runs`, update `last_synced_at`, ping Healthchecks success or fail with a summary.

### Implementation details

Code: [`apps/server/src/bank/`](../../apps/server/src/bank/) (`sync.ts`, `mapping.ts`,
`scheduler.ts`); matching in `packages/core/src/matching.ts`.

- **Overlap window:** each account is fetched from the later of `import_from` and
  _latest imported date − 10 days_ (`OVERLAP_DAYS`, same as the matching window). Known import
  ids are skipped, so the overlap only catches late-booked transactions.
- **Import ids** without `entry_reference`/`transaction_id` are `h:` + a SHA-256 of date, amount,
  counterparty, memo and the _occurrence_ of that combination in the feed, so two identical
  coffees on one day stay two transactions.
- **Matching** follows ADR 0011. A matched hand-entered row is `approved = false` and at least
  `cleared` (reconciled stays reconciled). Each candidate is used once per run.
- **Scheduled transactions** ([ADR 0013](../adr/0013-scheduled-transactions.md)): before the
  accounts are synced, due occurrences of the budget's schedules are entered (errors are logged
  and don't fail the sync). A matched transaction with `from_schedule` takes the import id and
  becomes cleared but **stays approved**. The next occurrence of a schedule of the account (as
  source, or as target of a recurring transfer, amount negated) due within the next 10 days is a
  candidate too, in the same set as the entered transactions: if it is the only one that fits, it
  is entered now (scheduled date, import id, cleared, approved) and the schedule advances;
  otherwise (two candidates) the import is a new, unapproved transaction.
- **Pending transactions:** a `PDNG` entry becomes a row with `pending = true`, `uncleared`,
  unapproved. It counts towards balances and activity (the register reflects what the bank has
  reserved) but not towards the cleared balance, so the bank-balance difference is unaffected.
  Each sync reconciles the account's pending rows before importing the rest:
  - same import id, still `PDNG` → date, amount (not for split transactions) and raw data follow
    the bank; same import id, now `BOOK` → the row is the booking;
  - a booked entry with an unknown import id and exactly one pending row of the same amount within
    ±10 days (the matching rule of ADR 0011) → that row is the booking: it takes the import id,
    date, amount and raw data, becomes `cleared` and not pending; category, payee, memo and
    approval stay as they are. Pending rows are matched before hand-entered ones;
  - a pending row the bank no longer lists (inside the fetched date range) is deleted, with the
    other half if the user made it a transfer. Nothing is deleted when the pending request itself
    failed. The booking, if it comes later, is imported as a new transaction.
  - A pending entry that fits a hand-entered transaction or a schedule's next occurrence is not
    imported at all; the booking takes that transaction over later, as before.
  - Pending entries get payee and category from rules, but are never linked as transfers (rule
    transfer action, debt category): they may vanish. The category of a debt category is left
    empty instead, for review.
- **Categorization:** `applyRules` over the budget's rules (by `sort_order`), then the payee's
  `last_category_id`. Imports never write `last_category_id`. Tracking accounts never get a
  category.
- **Balance:** the first available type in the order `CLBD, ITBD, OPBD, XPCD, PRCD, VALU, CLAV,
  ITAV, OPAV, FWAV, OTHR, INFO` (booked before expected before available). The API documents the
  amount as unsigned; a leading `-` is honored. Stored in `bank_accounts.bank_balance` with the
  time of the sync.
- **Runs:** one `import_runs` row per attempt, with `stats.accounts[]` (`fetched`, `imported`,
  `matched`, `skipped`, `error`). A failing account doesn't stop the others; the run is `failed`
  if any account failed. A 401/403 from the bank (`requiresReauthorization`) aborts the run and
  marks the connection `expired`. Skipping an expired connection also records a failed run.
- **Retries:** transient errors (HTTP 408/429/5xx, network, timeout) make the pg-boss job fail
  and retry with backoff (3 times); consent errors and other 4xx are not retried. Retrying is
  safe: imports are idempotent.
- **Schedule** (container time zone, plus a per-connection 0–14 minute offset): daily 06:00,
  twice daily 06:00/18:00, four times daily 00/06/12/18, or off. Rescheduled at startup and
  whenever the connection changes (`Importer.reschedule`); expired connections are unscheduled.
- **API:** `POST /api/workspaces/:id/bank/connections/:cid/sync` (editor; runs a user-present sync
  and returns `{ run }`, 409 when not active or already running) and
  `GET …/runs` (viewer; the last 20 runs).

### Readable bank texts

Code: `apps/server/src/bank/remittance.ts` (pure parser), `backfill.ts`, `details-routes.ts`.

German banks put machine references into the remittance lines (`EREF+ … MREF+ … CRED+ … SVWZ+ …`
or labelled `Mandatsreferenz: …`), often broken into 27/35-character lines. `parseRemittance`
turns the lines (or the `note`) into a **purpose** and structured **details**:

- Recognized: the DK tags `EREF`, `MREF`, `CRED`, `KREF`, `DEBT`, `OAMT`, `COAM`, `ABWA`, `ABWE`,
  `IBAN`, `BIC`, `SVWZ` (`TAG+value`, `TAG+ value`, `TAG: value`), and labels such as
  `End-to-End-Ref.:`, `Mandatsreferenz:`/`Mandatsref:`, `Gläubiger-ID:`/`Glaeubiger-ID:`,
  `Kundenreferenz:`, `Verwendungszweck:` and English equivalents (labels need the colon). A tag
  broken across two lines (`CR` / `ED+`) is rejoined; `TAG+` may follow a digit (values glued
  together), but not a letter.
- The purpose is everything that is not a recognized reference, in the original order (the content
  of `SVWZ+` is just text to keep). Nothing is lost: a marker with an implausible value (e.g. a
  `BIC+` that is no BIC, a repeated tag) stays in the purpose as written, and words after a
  one-word reference value stay in the purpose. Text without any structure comes out unchanged.
- `NOTPROVIDED`/`NONREF` values are dropped. Card noise (`Folgenr. 001`, `Verfalld. 2812`, ISO
  timestamps) moves out of the purpose into the "other details".
- Valid IBANs (checksum) in free text are added to the details but stay in the purpose.
- If only references remain, the purpose is empty and the **memo is null**; the register's bank
  icon shows the details.

Consequences for the rest of the system:

- `memo` of a new imported transaction is the purpose. **Rules still match the full remittance
  text** (`MappedTransaction.remittance`, the old memo), so existing rules and conditions on
  mandate references or creditor IDs keep working.
- **Import ids are computed from the full text**, not the purpose, so existing hash-based ids
  don't change (a test pins this); otherwise the next sync would duplicate every transaction.
- **Backfill at startup** (after migrations, `backfillReadableMemos`): imported transactions whose
  `memo` still equals what the old mapping would have produced from their `import_data` get the
  purpose. Edited memos are left alone. Idempotent by comparison (no marker); the number of changed
  rows is logged.
- `GET /api/workspaces/:id/transactions/:tid/bank-details` (viewer; 404 for non-imported or foreign
  ids) returns `{ purpose, details, extra, counterparty: { name, iban }, original }`; the register
  shows it in a popover on the bank icon.

### Rate limits

Without the user present, PSD2 limits access to about **4 requests per day per account** (varies
by bank). Defaults therefore: sync every 6 hours at most; transactions and balances count
separately, so the default is twice a day. "Sync now" in the UI happens with the user present and
sends the PSU headers `Psu-Ip-Address` (the client IP, see
[deployment](../operations/deployment.md#client-ip-and-trusted_proxies))
and `Psu-User-Agent` on the transactions and balances requests, so it doesn't count towards the
unattended limit. The API reference lists further optional PSU headers (`Psu-Referer`,
`Psu-Accept`, …) that we don't send.
