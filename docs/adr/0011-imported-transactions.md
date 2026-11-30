# 0011 — Imported transactions: match, apply rules, then approve

- **Status:** Accepted
- **Date:** 2026-11-13

## Context

M2 imports transactions automatically. The owner keeps entering some transactions by hand right
away (e.g. a card payment at the till) and the bank delivers them days later. Imports should be
categorized as far as possible without the user, but the user wants to see every imported
transaction before trusting it — like YNAB's approval workflow.

## Decision

- **Matching (like YNAB).** An imported transaction is matched to an existing transaction of the
  same account with the same amount, a date within ±10 days and no `import_id` yet. Exactly one
  candidate → the existing transaction takes over the `import_id` (and `import_data`) instead of a
  new row being created; its date, payee and category stay as entered. Several candidates → no
  match (a new row, the user sorts it out). Matched hand-entered transactions become unapproved so
  the user sees the match; a match that came from a scheduled transaction stays approved
  ([ADR 0013](0013-scheduled-transactions.md)).
- **Categorization order** for new imported rows: payee/category rules
  ([data-model.md](../domain/data-model.md#rules)), then the payee's remembered category
  (`payees.last_category_id`), else uncategorized. Rules can also be applied to existing imported
  rows afterwards (same outcome, approval untouched, remembered category not used or written;
  see data-model.md#rules).
- **Approval.** `transactions.approved` is false for imported rows and for matched hand-entered
  rows, and true for everything entered by hand or by a schedule. "To review" = on-budget and unapproved **or** uncategorized (a transfer half
  needs no category unless the other account is a tracking account, [ADR 0012](0012-transfers.md)). Approving is one click per row or for all visible rows; editing a row approves it.
- **Deleting an imported row is remembered** (`ignored_imports`), so the importer's overlap window
  doesn't bring it back.
- **Import start date** suggested when mapping: today − 30 days for an account that already has
  transactions (the overlap is caught by matching), as far back as the bank delivers for a new
  account.
- **Balance differences** between bank and Budget Budget are shown on the account with a
  one-click balance adjustment (a cleared, approved transaction, uncategorized in tracking
  accounts and categorized into Ready to Assign in on-budget accounts, like a starting balance).

## Consequences

- One extra boolean on transactions and one small table; existing rows are approved.
- Matching can pick the wrong one of two similar transactions only when exactly one candidate
  exists in the window, which is the case YNAB handles the same way; unapproved state makes it
  visible.
