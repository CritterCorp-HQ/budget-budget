# 0012 — Transfers: two linked transactions

- **Status:** Accepted
- **Date:** 2026-11-14

## Context

Money moves between the budget's own accounts: savings, credit card payments, paying off a loan
that is tracked as an account. Both accounts may be bank-synced, so both sides of one transfer
can be imported separately. A transfer between two on-budget accounts is neither income nor
spending; one between an on-budget and a tracking account is, because the money leaves or enters
the budget. `transactions.transfer_transaction_id` existed since M1 but nothing created transfers.

## Decision

- **A transfer is two transactions**, one per account, with opposite amounts and the same date,
  each pointing to the other via `transfer_transaction_id` (FK to `transactions.id`,
  `ON DELETE SET NULL`, indexed). Payee is null on both halves; the UI shows the direction and
  the other account. The other account's id and name are read with a self-join, not stored: the
  link is the single source of truth and can't drift (a denormalized account id would need
  maintenance on every account move).
- **Both halves change together**: date and (negated) amount edits on either half are mirrored,
  all in one database transaction. Memo, cleared, approval and import id stay per side (a bank's
  memo on one side shouldn't be overwritten by what the user typed on the other). The counterpart
  created by a transfer starts with a copy of the memo.
- **Categories**: only the on-budget half of a transfer to a tracking account may carry one
  (`transferCategoryAllowed` in core); it is optional at entry and uncategorized means "to review".
  Between two on-budget accounts neither half has a category (400 `category_not_allowed`). Budget
  activity needed no change: it already sums categorized transactions of on-budget accounts, so
  the on-budget half counts and tracking-side halves never do.
- **To review** (`needsReview` in core, mirrored in SQL for the list, the count and the budget
  summary): on-budget, and not approved **or** (no category and (not a transfer or the other
  account is a tracking account)). An unapproved (imported) transfer half is therefore reviewed,
  although it needs no category.
- **Linking instead of duplicating.** When a transfer is created, or a transaction is converted
  into one, the target account is searched for exactly one transaction with the opposite amount,
  a date within the match window (`MATCH_WINDOW_DAYS`, `findMatch`), no transfer and not a
  starting balance. If there is one it becomes the other half (keeping its own date, import id and
  cleared state; payee dropped, category dropped where not allowed; approved, since the user
  acted). Otherwise an uncleared, approved counterpart without import id is created. With both
  accounts synced, the user marks one imported side as a transfer and the other imported side is
  linked, not duplicated.
- **Import matching** now also considers hand-entered transfer halves as candidates, so the bank
  import of a hand-entered transfer takes over the import id of its half (unapproved and cleared,
  ADR 0011) in each account.
- **Unlinking and deleting.** Deleting one half deletes both (each half with an `import_id` is
  remembered in `ignored_imports`). Turning a transfer back into a transaction
  (`transferAccountId: null`) deletes the counterpart if it has no `import_id`; otherwise it stays
  as an ordinary, unapproved transaction. Retargeting is unlink plus link.
- **API**: `transferAccountId` on `POST`/`PATCH` (mutually exclusive with a payee). Same account on
  both sides, a closed or foreign target, starting balances as transfer are rejected
  (`same_account`, 409 `account_closed`, 400 `invalid_reference`, 400 `transfer_not_allowed`).
  Rows carry `transferAccountId`, `transferAccountName`, `transferTransactionId` and `isTransfer`.
- Server code for other features (recurring transactions): `createTransfer`, `linkTransfer`,
  `unlinkTransfer`, `deleteTransaction` in `apps/server/src/transactions/transfers.ts`, all taking
  the caller's database transaction.

## Consequences

- Balances of both accounts are correct without any special handling; reports that should ignore
  transfers can filter on `transfer_transaction_id`.
- A wrong automatic link (one unrelated transaction with the same amount in the window) is
  possible, as with import matching; the linked half is visibly a transfer and can be unlinked.
- A balance adjustment can't be told apart from other transactions and may be linked as a
  counterpart if it has the matching amount (starting balances are excluded).
- Deleting an account with transfer halves stays refused (it has transactions).
