# 0030 — Offline entry and PWA: IndexedDB queue, idempotent create by client id

- **Status:** Proposed (implemented without a separate refinement, at the owner's explicit
  request; the scope below is the assumption to review)
- **Date:** 2026-12-12

## Context

Transactions are often made on the go (cash, a card at a shop), where the connection is missing or
slow. Without it the app could not be used for exactly the thing it is used for most, and it could
not be installed on a phone. Offline use brings two hard-to-reverse choices: what the device stores
and how it is brought back in line with the server, and how the server copes with the same entry
arriving more than once (a response lost on the way, two tabs, a retry).

Budgeting itself needs the whole server state (the budget screen, balances, targets). Making all of
that work offline would mean a second implementation of the budgeting logic on the client and a
conflict model for every edit. The vision (R1–R7) does not need it: what has to work on the go is
_writing down what was just spent_.

## Decision

**Installable app.** A web app manifest (German name and description, theme color = the primary
green, icons generated from the logo incl. a maskable one) and a service worker generated at build
time by `vite-plugin-pwa` (Workbox `generateSW`). The service worker precaches the app shell (the
files `vite build` emits) and answers navigations with `index.html`; **`/api` and `/mcp`
([ADR 0028](0028-mcp-endpoint.md), the one endpoint outside `/api`) are never cached or
intercepted**: they have no runtime caching rule and are excluded from the navigation fallback. There
is no service worker in development. A new version is not swapped in silently
(`registerType: "prompt"`): a notification "Neue Version verfügbar" offers the reload, because
reloading would throw away a half-filled entry form. The server needs no special handling (static
files without cache headers; the browser revalidates `sw.js` and the manifest), see `app.test.ts`.

**Scope: entering new transactions.** Offline, the account register's new-transaction form works,
including transfers, splits and tags. What is deliberately
_not_ offline: viewing the register or the budget (they show an offline notice), editing or deleting
existing transactions, schedules and repeating entries (a future date or a repetition makes a
schedule, which needs the server; the form says so), everything else. This keeps the offline
surface to one write that never conflicts: creating a row.

**Client-side storage: IndexedDB, two stores** (`offline/db.ts`, hand-written thin wrapper, no
library; `fake-indexeddb` in tests):

- `cache`: a read cache of what the form needs. The queries for accounts, categories, payees and
  tags, and the session (`me`, `setup`) save their last result and, when the server cannot be
  reached (`fetch` rejects, or 502/503/504), answer from it (`offline/cache.ts`). Their query
  functions run without a connection (`networkMode: "always"`) for that. Every other query is
  untouched. Not TanStack Query's persister: it saves the whole cache (transactions included) and
  needs the user known before anything is restored; the app has to start without a connection.
- `queue`: the entries made offline, `{ id, userId, budgetId, createdAt, input, status, error }`,
  per user and budget. `input` is what the form produced (account, date, signed amount, payee name
  or transfer account, category, splits, memo, tag ids).

Both belong to a user. A different user signing in on the same browser never sees or sends the
other's; **signing out deletes the cache and the queue of that user** and warns first when entries
are still in the queue (waiting or failed), because they are lost with it. A session that merely
expires keeps both on the device, so the entries can still be sent after signing in again. The
data is as exposed as the browser profile is: a shared device needs a sign-out (stated in the
user-facing notice of the sign-out dialog; no encryption at rest, the key would have to live next
to the data).

**Sync** (`offline/sync.ts`): on app start, on the browser's `online` event, when the tab becomes
visible and every 30 seconds while something is waiting and the browser says it is online; strictly
in entry order; one attempt at a time. No Background Sync API (Safari lacks it), so entries are only
sent while the app is open: a header badge shows the state (offline, N pending, failed, sign-in
needed), and the register lists the entries as "Ausstehend" rows that can be edited (with the same
form) or discarded until the server has them. Outcome of a send:

- 2xx: the entry leaves the queue, the budget's queries are invalidated.
- Network error, 408, 429, 5xx: retry later; the loop stops so the order is kept.
- 401: queue and cache are kept, the badge asks to sign in again, nothing is sent until then.
- Any other 4xx (an account, category or payee deleted or changed meanwhile, `account_closed`, a
  viewer's `403`, …): the entry **stays**, marked failed with the server's reason, and is not sent
  again until the user edits it (which makes it pending again) or discards it. Nothing is dropped
  silently, nothing is retried in a loop.

**Idempotency by client id** (server). The client generates a UUID per entry
(`crypto.randomUUID()`) when the form is submitted, _also online_: the online request carries it
too, and if its connection fails on the way the entry is queued under the same id, so the server
cannot end up with it twice. `POST /api/budgets/:budgetId/transactions` accepts an optional `id`:

- unknown id: created with that id (201); for a transfer the id is that of the row in the posted
  account, the other half gets a generated one;
- id of a transaction in **this budget**: nothing is created, that transaction is answered (200,
  same shape). A replay never modifies it: the first request wins;
- id of a transaction in **another budget**: 409 `id_conflict`. (404 would be the existing style
  for foreign ids, but here the id exists and the client must not mistake it for a missing
  reference. Ids are random; nothing useful leaks.)
- two requests with a new id at once: the primary key lets one win, the other repeats and finds it.

No migration: `transactions.id` is already a client-suppliable uuid primary key. Tags have their
own endpoint (`PUT …/transactions/:id/tags`, a replacement, so repeating it is harmless): a queued
entry sets them after the create succeeded. If only that step is refused, the entry stays failed
and the next attempt finds the transaction (200) and tries the tags again.

**Importer.** A synced entry is an ordinary manual transaction with the date that was entered, so
matching against imported transactions ([ADR 0011](0011-imported-transactions.md)) works unchanged:
an import arriving before the sync simply creates its own row, and the later sync adds the manual
one (the user sees both and resolves it as for any other duplicate; a delay of a day or two is
well inside the matching window, but the bank can be faster than a phone in a pocket).

## Consequences

- A phone can install the app and enter transactions in a basement or on a train; they appear
  as pending rows and are sent automatically when the app is open again with a connection.
- The offline surface stays small: one write path plus a read cache of four lists. New queries are
  online-only unless someone opts them into `persisted()` and thinks about what the form needs.
- Entries are only sent while the app is open. Someone who enters offline and closes the app has
  to open it again online; the header badge is the reminder.
- The queue lives in the browser: clearing site data loses unsent entries, and a lost phone
  exposes the cached lists (account names, categories, payees, no balances and no transaction
  history) and the unsent entries until the session is signed out elsewhere (that does not clear
  the device).
- Two tabs may both send an entry; the idempotent create makes that harmless, and they share the
  queue through IndexedDB and a `BroadcastChannel`.
- Schema changes of a persisted query's result are read back as they were saved; an update that
  changes the shape of `accounts` or `categories` is served stale data until the next successful
  load. The cache is only read when the server is unreachable.
- Browsers delete data of sites that are not visited for a long time (Safari after seven days
  without use, unless the app is installed to the home screen); a pending entry is expected to
  be sent long before that.
- The service worker makes `sw.js` and the precache part of every release: a bug there reaches
  installed apps until they update, which is why updates are offered visibly.
