# 0014 — Split transactions: lines in a child table

- **Status:** Accepted
- **Date:** 2026-11-15

## Context

One payment often covers several categories: a supermarket receipt with groceries and household
goods, a salary slip with net pay and a reimbursement. YNAB calls this a split. The data model
reserved `transaction_splits` since M1 and kept the parent's `category_id` null for it, but
nothing created splits. Later work (credit card payment categories, reports, YNAB import) builds
on the shape chosen here.

## Decision

- **Table `transaction_splits`**, child of `transactions` (`ON DELETE CASCADE`): `amount` (signed
  like the parent), `category_id` (nullable, `ON DELETE SET NULL`), `memo`, optional `payee_id`
  (overrides the parent's payee for that line) and `sort_order`. A transaction with at least one
  line **is a split**; its own `category_id` stays null.
- **The lines add up exactly** to the parent's amount and there are at least two
  (`validateSplit` in `packages/core/src/splits.ts`, checked by the API: 400 `splits_mismatch`).
  A line may have the opposite sign (a refund inside a purchase).
- **Only on-budget, never transfers.** Tracking accounts have no categories, so a split there is
  refused (400 `split_not_allowed`), as is a split transfer half or a split together with a
  parent `categoryId`. Lines that are themselves transfers (one payment, part of it moved to
  another account) are a possible later extension and out of scope; a split is never picked as
  the counterpart of a new transfer and can't be converted into one.
- **Budget math uses the lines instead of the parent.** Activity and income aggregate
  `category_id` and `amount` of the lines of splits plus the categorized unsplit transactions,
  both grouped in SQL. A line in the income category is income. A split line without a category
  is "uncategorized": the split counts once in `uncategorized.count`, its sum is the sum of those
  lines.
- **Review.** A split needs review if it is unapproved or any line lacks a category
  (`needsReview` in core, mirrored in SQL for the list filter and the review count). A complete,
  approved split needs none, although its own `category_id` is null.
- **API.** `POST`/`PATCH` take `splits: [{ amount, categoryId?, memo?, payeeId? | payeeName? }]`
  (at most 50 lines); `splits: null` or `[]` on PATCH dissolves the split (the parent then takes
  its category from `categoryId`). Changing the parent's amount of a split without sending the
  lines is 400 `splits_mismatch`. List rows carry `splits` (empty for normal transactions), loaded
  for the page in one query. `q` also searches the memos of the lines. Every category and payee id
  of a line is looked up within the budget.
- **Import.** Matching and rules are unchanged: a matched transaction that is a split stays one
  (the import only sets import id and cleared state); rules never split.
- **Payee memory.** Saving a split doesn't change `payees.last_category_id`.
- **Scheduled transactions don't carry splits** (out of scope for now): the entry form hides
  "Aufteilen" for repeating or future-dated entries, which become schedules (ADR 0013).
- **UI.** The entry form's "Aufteilen" turns the category field into line editors with the amount
  still to distribute live ("Rest zuweisen" fills the last line); saving is disabled until it is 0.
  The register shows "Aufgeteilt (n)" as the category, expandable into the lines (click, or
  right/left arrow on the focused row).

## Consequences

- Reports and exports must read lines for splits (parent `category_id` is null); the pattern is
  `union all` of unsplit categorized transactions and lines, see `budget-months/summary.ts`.
- Deleting a category sets its lines' category to null, like transactions: the split then shows up
  in the review.
- Split lines have no cleared/approved state of their own; those belong to the transaction.
