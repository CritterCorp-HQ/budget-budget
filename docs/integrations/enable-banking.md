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

`/api/budgets/:budgetId/bank/credentials` (code: `apps/server/src/bank/credentials-routes.ts`):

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

The redirect is performed by the user's browser, so `APP_URL` only has to be reachable from that
browser, not from the internet. _To verify: whether Enable Banking accepts non-HTTPS redirect
URLs (e.g. `http://192.168.x.x`) in production._ (The owner's installation uses HTTPS.)

## Re-authorization

PSD2 consents expire (typically 90–180 days, bank-specific). Re-authorizing must be a one-click
affair in the UI:

- Each connection shows its status and "access valid until" with days remaining.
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
  - An import runs immediately to close the gap.

## Sync

Runs as a scheduled job per connection (see [ADR 0006](../adr/0006-single-process-api-and-importer.md)).

1. Skip if the connection isn't `active` or `valid_until` has passed (mark `expired`).
2. Ping Healthchecks `/start` (if configured).
3. For each mapped bank account, fetch transactions from
   `max(import_from, last booked date − overlap window)` following continuation keys, and the
   balance.
4. Map each transaction:
   - amount: `transaction_amount.amount` is unsigned; negate for `credit_debit_indicator = DBIT`.
     Parse with `parseDecimal` (no floats).
   - date: `booking_date`, falling back to `value_date`, then `transaction_date`.
   - payee: `creditor.name` for outflows, `debtor.name` for inflows; memo from
     `remittance_information`.
   - `import_id`: `entry_reference`, else `transaction_id`, else a hash of
     date + amount + counterparty + remittance. (Firefly found `transaction_id` often empty.)
   - only `status = BOOK` for now. Pending transactions are a later feature (they change id when
     booked, so they need matching).
5. Skip import ids in `ignored_imports`; match against hand-entered transactions; apply
   payee/category rules, then the payee's remembered category; insert unapproved with
   `ON CONFLICT (account_id, import_id) DO NOTHING`
   ([ADR 0011](../adr/0011-imported-transactions.md)).
6. Store the bank balance on `bank_accounts`; the UI shows differences with a one-click balance
   adjustment.
7. Write `import_runs`, update `last_synced_at`, ping Healthchecks success or fail with a summary.

### Rate limits

Without the user present, PSD2 limits access to about **4 requests per day per account** (varies
by bank). Defaults therefore: sync every 6 hours at most; transactions and balances count
separately, so the default is twice a day. "Sync now" in the UI happens with the user present and
should send the PSU headers (`Psu-Ip-Address`, `Psu-User-Agent`) so it doesn't count towards the
unattended limit. _To verify against the API reference before implementing._
