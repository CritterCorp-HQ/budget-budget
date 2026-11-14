# 0013 — Scheduled transactions

- **Status:** Accepted
- **Date:** 2026-11-14

## Context

Rent, salary, subscriptions and loan payments are known in advance. Entering them by hand each
month is tedious, and the bank import then finds a hand-entered twin and (ADR 0011) marks the match
as unapproved, so the user reviews something they themselves expected. YNAB solves this with
"scheduled transactions"; the roadmap asks for recurring transactions that an import matches
without needing approval.

## Decision

- **Schedules** are their own table, `scheduled_transactions`, per budget: account, `next_date`
  (the next occurrence that was not entered yet), `anchor_date`, frequency (`frequency_unit`
  `once|day|week|month|year` + `frequency_interval` ≥ 1), optional `end_date` (inclusive), signed
  amount, payee, category, memo and an optional `transfer_account_id` (a recurring transfer: the
  rules of [ADR 0012](0012-transfers.md) apply — no payee, categories only towards a tracking
  account, 400/409 as for transactions). A future-dated transaction without repetition is a
  `once` schedule, like YNAB's.
- **Anchor day.** Monthly and yearly occurrences are computed from `anchor_date` (the series'
  start, reset whenever the user changes the date or the frequency), never from the previous
  occurrence: a schedule starting on Jan 31 gives Feb 28/29, Mar 31, Apr 30 and does not drift to
  the 28th. The arithmetic is pure and lives in `packages/core/src/recurrence.ts`
  (`nextOccurrence`, `occurrencesThrough`, `nextAfter`).
- **Materialization.** An occurrence dated today or earlier (today = container time zone, like the
  pg-boss schedules) becomes a real transaction: approved, uncleared, with payee, category and memo
  of the schedule, dated with the occurrence (not the day it ran). A recurring transfer is created
  with `createTransfer`, so both halves exist and are marked. Missed occurrences are all caught up,
  in order. The schedule's `next_date` advances; a finished schedule (one-off, past its end date)
  is **deleted** — the transactions stay.
  - It runs once at startup, daily at 00:02 as a pg-boss cron job (queue `scheduled-transactions`),
    before every bank sync (so an import on the due day finds its transaction), and right after
    creating or editing a schedule. If pg-boss cannot start, an in-process hourly timer does the
    same.
  - **Idempotent and race-safe:** each schedule is processed in its own database transaction that
    locks the row (`FOR UPDATE SKIP LOCKED`), enters all due occurrences and advances `next_date`
    before committing. A concurrent run skips a locked row or, after the commit, finds nothing due.
    API actions (skip, enter now) lock the row the same way (waiting instead of skipping).
  - **Closed accounts:** schedules of a closed account are left alone and catch up when the
    account is reopened (they are not deleted). A schedule whose entry is rejected (e.g. the
    transfer's other account was closed) is skipped and logged, the rest still runs; it is
    retried on the next run.
- **`transactions.from_schedule`** (boolean) marks transactions that came from a schedule — both
  halves of a transfer. A flag rather than a foreign key to the schedule: the information has to
  survive the end of the schedule (the last occurrence of a finished series, a bank booking that
  arrives days after the due date), and the UI and the import need only the fact, not the series.
- **Import matching.** `findMatch` (same amount, ±10 days, exactly one candidate overall) now
  considers two kinds of candidates:
  1. transactions without import id as before; if the match has `from_schedule` it takes the
     import id and becomes cleared but **stays approved** (it does not appear in "to review", if
     it has a category). Hand-entered matches keep ADR 0011's behaviour (unapproved).
  2. **pending occurrences**: the next occurrence of schedules of this account (as source, or as
     target of a transfer with the amount negated) that is due within the next
     `MATCH_WINDOW_DAYS` days, for the bank booking before the due date. Matching one enters that
     occurrence right then — dated with its scheduled date, with the import id, cleared and
     approved — and advances the schedule, so the due-day run does not enter it again. Only the
     next occurrence is a candidate (a following one only after the first was matched in the same
     run), so a weekly schedule does not become ambiguous with itself.
     A transaction and a pending occurrence that both fit are two candidates: no match, the import
     becomes a new unapproved transaction and the user sorts it out. For a recurring transfer each
     account's import matches its half; if the half already carries another import id (a linked
     imported counterpart), the import is imported as a new transaction instead.
- **API** `/api/budgets/:budgetId/scheduled-transactions` (viewers read, editors write): `GET`
  (optional `accountId`, also matches the transfer target; next date, `frequency {unit, interval}`,
  names), `POST` (`date` = first occurrence; an occurrence already due is entered immediately),
  `PATCH …/:id` (`date` is the next occurrence), `DELETE …/:id`, `POST …/:id/skip` (advance
  without creating), `POST …/:id/enter-now` (enters the next occurrence **with its scheduled
  date**, like YNAB — a future date makes a future-dated transaction — and advances). Ids are
  budget-scoped: 400 `invalid_reference` in the body, 404 in the path.
- **Budget effect.** A schedule has no effect on balances, activity, Ready to Assign or the budget
  screen until an occurrence is entered.
- **Web.** The entry form has a "Wiederholen" select (never, weekly, every 2 weeks, monthly, every
  3 months, yearly, custom). A repetition, or a future date without one, creates a schedule instead
  of a transaction. The register shows the next occurrences within 30 days above the rows, dimmed
  with actions (enter now, skip, edit, delete); transactions from a schedule carry a repeat icon;
  the page "Wiederkehrend" lists and edits all schedules.

## Consequences

- Expected transactions are confirmed by the bank import instead of reviewed, and the budget screen
  stays honest because nothing counts before its date.
- Amounts must match exactly. A varying amount (electricity, a variable-rate loan) does not match
  and needs the usual review; a tolerance or "amount varies" flag is a possible later feature.
- Because entry happens at the due date and the bank books later, an account shows the scheduled
  transaction (uncleared) for a few days until the import clears it.
- An occurrence missed while a schedule's entry is rejected is not lost: it stays due and is
  entered when the cause is fixed (e.g. the account reopened), dated with its original date.
- A one-off schedule entered through the import before its date, or a wrong automatic match (an
  unrelated booking of the same amount in the window), behaves like any other import match and can
  be corrected by hand.
