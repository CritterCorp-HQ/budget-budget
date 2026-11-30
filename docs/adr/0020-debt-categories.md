# 0020 — Debt categories: a category linked to a loan account

- **Status:** Accepted
- **Date:** 2026-11-16

## Context

Paying off a loan that is tracked as an account is a transfer from an on-budget account to a
tracking account, and the on-budget half carries a category because the money leaves the budget
([ADR 0012](0012-transfers.md)). That category is optional and nothing ties it to the loan, so a
payment can be entered as an ordinary expense (the loan balance doesn't move) or a transfer can be
left uncategorized (the review keeps asking). YNAB has "debt" goals for such categories; the
import skipped them ([ADR 0017](0017-ynab-import.md)). The owner's wish: a category linked to an
account, where every transaction in the category is always a transfer to that account.

## Decision

- **The link.** `categories.debt_account_id` is nullable, unique and references `accounts`
  (`ON DELETE SET NULL`: deleting an empty account only drops the link, the category and its
  assignments stay). A check constraint allows it on regular categories only and never together
  with `payment_account_id` ([ADR 0016](0016-credit-card-payment-categories.md)). The category
  stays an ordinary regular category otherwise: grouped, assigned to, hidden, moved, targeted.
  Opt-in, so existing budgets are untouched by the migration.
- **Which accounts.** Only **tracking** accounts (`on_budget = false`, any type; loans in
  practice). A transfer between two on-budget accounts has no category by ADR 0012, so a link to
  an on-budget account couldn't hold. One debt category per account, one account per category.
  A linked account can't become an on-budget account (409 `has_debt_category`). A **closed**
  account can't be linked (409); closing a linked account keeps the link, and nothing can then be
  transferred to it, so payments stop being enterable (409 `account_closed`) until it is reopened
  or the link is removed.
- **The invariant**, for transactions of on-budget accounts:
  1. a transaction in the debt category is a transfer to the linked account, and
  2. the on-budget half of a transfer to the linked account carries the debt category.
     The rules are the pure `resolveDebt` in `packages/core/src/debt.ts` (unit tested), which turns
     "the request names category and/or transfer target" into a consistent pair or an error:
  - Naming the debt category (create, or edit/register) **makes the transaction a transfer to the
    loan** (linking an opposite booking in the loan account, else creating the counterpart, as for
    any conversion); a payee sent along is dropped. If the transaction was a transfer elsewhere it
    is moved to the loan. Naming the debt category together with another explicit transfer target
    is 400 `debt_category_conflict`.
  - A transfer to the loan **takes the debt category**, also when created from the loan's own
    register (the on-budget half gets it). Naming a different category (or removing it) on such a
    half is 400 `debt_category_locked`; the way out is to turn it back into a transaction.
  - A debt category that was only _kept_ goes when the transfer is removed or retargeted
    (`transferAccountId: null` / another account): the transaction is then uncategorized. A
    leftover imported counterpart ([ADR 0012](0012-transfers.md): kept as an unapproved
    transaction) loses a debt category as well.
- **Where it is enforced.** One place per kind of path, all in the caller's database transaction:
  manual create and edit (`transactions/routes.ts`), every transfer creation and conversion
  (`pair` / `createTransfer` in `transfers.ts` set the category on the on-budget half, so
  scheduled materialization, enabling the link and imports get it for free), the bank import
  (rules and payee memory: after inserting, a row in a debt category is linked with
  `linkTransfer`; it stays unapproved for the review; if the loan is closed the category is not
  set), applying rules afterwards (same conversion; the preview counts it), schedules (the
  schedule routes resolve like transactions), and the YNAB import (below). Approval and
  reconciliation don't touch categories. A split line in a debt category is 400
  `split_not_allowed` (consistent with "no transfer lines", [ADR 0014](0014-split-transactions.md)).
- **Enabling the link** (`PUT categories/:id/debt-account {accountId}`) brings the existing data
  in line, in one database transaction, and answers with the category listing plus
  `converted` and `adjusted`: transactions in the category that are not transfers are
  **converted** to transfers (oldest first; a matching booking in the loan account is linked,
  else a counterpart is created, which changes the loan's balance); transfers from on-budget
  accounts to the loan get the category; transfers elsewhere lose it (they show up in the
  review); scheduled transactions follow the same rules. It is **refused** (409 `split_lines`)
  while split lines use the category, because a line can't be a transfer; the user changes those
  first. The UI explains the conversion in the dialog before it happens.
  **Removing the link** (`accountId: null`) changes no transaction: the transfers keep the
  category, which is an ordinary one again.
- **Deleting** a debt category is refused (409 `debt_category`), as is merging another category
  into it by `replacementId`: both would break the invariant. Remove the link first.
- **Budget math** is unchanged: the on-budget half is a categorized transaction, so a payment
  lowers the category's available amount (ADR 0012); the loan's tracking half never counts.
- **Target: reuse `set_aside` every 1 month, no new type.** YNAB's debt goal is the monthly
  payment: `needed = payment − assigned this month`, which is exactly what a monthly set-aside
  computes (`required = amount`, due dates counted per month). A new target type would need an
  enum migration, a check-constraint branch and a UI form for identical arithmetic; the due date
  of the set-aside doubles as the payment day. The category menu offers the normal target
  dialog.
- **YNAB import.** The API doesn't say which category belongs to which loan, so the import
  derives it from the data and links only when the result obeys the invariant on its own: the
  category has a `DEBT` goal; all its transactions are transfers to one tracking account (with no
  transactions: the account with the same name); no split line uses it; every transfer from an
  on-budget account to that account is in the category; the account isn't linked yet. Otherwise
  nothing is linked and the report says why (`debt_link_skipped`, informational). `DEBT` goals
  become the monthly set-aside above whether or not the category is linked (they were skipped
  before). Scheduled transfers get the category their transfer implies, a schedule in the debt
  category that isn't such a transfer loses it (reported as a dropped category).
- **UI (German first).** Category menu "Mit Konto verknüpfen (Kredit)" (or "Kreditverknüpfung
  ändern") opens a dialog with a select of the open tracking accounts that aren't linked yet and,
  when linked, "Verknüpfung lösen"; linked categories show a bank icon with a tooltip. In the
  transaction form and the schedule dialog, picking the debt category switches the payee/target
  to the loan, picking the loan as transfer target fills in the category and locks the field
  (with a hint), and leaving the transfer clears the category. Linked categories can't be deleted
  from the menu. Payment categories of cards can't be linked.

## Consequences

- A loan payment can no longer be entered as a plain expense in the debt category, and a transfer
  to the loan is never uncategorized: the loan balance and the category always move together.
- Linking an existing category can create counterparts in the loan account and so change its
  balance (the transactions were categorized as loan payments but never reached the loan); the
  response says how many.
- A transfer to the loan can't be put in another category (e.g. interest booked as a separate
  expense). Splits can't express it either. Interest has to be a separate transaction.
- Importing an unapproved booking in a debt category creates the loan-side half immediately;
  deleting the imported booking deletes both ([ADR 0012](0012-transfers.md)).
- Data written before the link (or by paths this ADR didn't foresee) that breaks the invariant is
  repaired when the transaction is next edited (a kept category without its transfer becomes the
  transfer), and by enabling the link again, which is idempotent.
