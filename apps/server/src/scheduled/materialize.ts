/**
 * Entering the occurrences of scheduled transactions as real transactions
 * (docs/adr/0013-scheduled-transactions.md).
 *
 * Everything that changes a schedule locks its row (`FOR UPDATE`) inside the caller's database
 * transaction and advances `next_date` in that same transaction, so an occurrence is entered
 * exactly once however many runs, syncs or requests race.
 */
import {
  addDays,
  isPendingOccurrence,
  MATCH_WINDOW_DAYS,
  nextAfter,
  nextOccurrence,
  occurrencesThrough,
  type Recurrence,
} from "@budget-budget/core";
import { and, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/client.ts";
import { accounts, scheduledTransactions, transactions } from "../db/schema.ts";
import { bookReturnsAll } from "../investments/booking.ts";
import type { Today } from "../lib/clock.ts";
import { bookInterestAll } from "../loans/booking.ts";
import type { Tx } from "../transactions/payees.ts";
import { createTransfer, TransferRejection } from "../transactions/transfers.ts";

export type ScheduleRow = typeof scheduledTransactions.$inferSelect;

export interface MaterializeLogger {
  warn(obj: object, msg: string): void;
}

export const recurrenceOf = (s: ScheduleRow): Recurrence => ({
  anchorDate: s.anchorDate,
  nextDate: s.nextDate,
  unit: s.frequencyUnit,
  interval: s.frequencyInterval,
  endDate: s.endDate,
});

interface ImportData {
  importId: string;
  importData: unknown;
  /** The account the import belongs to; for a transfer, which half takes the import id. */
  accountId: string;
}

/**
 * Enters one occurrence as a transaction dated `date`: approved, with payee, category and memo of
 * the schedule, marked `from_schedule`; a recurring transfer creates (or links, ADR 0012) both
 * halves. With `bankImport` the half in that account is the bank's: it takes the import id and is
 * cleared. Does not touch the schedule. Returns the ids of the half in the schedule's account and
 * the other half, and whether the import could be attached (false when the half already carries
 * another import id, which only happens when a transfer linked an imported transaction).
 */
export async function enterOccurrence(
  tx: Tx,
  schedule: ScheduleRow,
  date: string,
  bankImport?: ImportData,
) {
  let id: string;
  let counterpartId: string | null = null;
  if (schedule.transferAccountId) {
    const created = await createTransfer(tx, schedule.workspaceId, {
      accountId: schedule.accountId,
      targetAccountId: schedule.transferAccountId,
      date,
      amount: schedule.amount,
      categoryId: schedule.categoryId,
      memo: schedule.memo,
    });
    id = created.id;
    counterpartId = created.counterpartId;
    await tx
      .update(transactions)
      .set({ fromSchedule: true })
      .where(inArray(transactions.id, [id, counterpartId]));
  } else {
    const [account] = await tx
      .select({ closedAt: accounts.closedAt })
      .from(accounts)
      .where(eq(accounts.id, schedule.accountId));
    if (!account || account.closedAt) throw new TransferRejection({ error: "account_closed" });
    const [created] = await tx
      .insert(transactions)
      .values({
        accountId: schedule.accountId,
        date,
        amount: schedule.amount,
        payeeId: schedule.payeeId,
        categoryId: schedule.categoryId,
        memo: schedule.memo,
        fromSchedule: true,
      })
      .returning({ id: transactions.id });
    if (!created) throw new Error("transaction insert returned nothing");
    id = created.id;
  }

  let imported = false;
  if (bankImport) {
    const halfId = bankImport.accountId === schedule.accountId ? id : counterpartId;
    if (halfId) {
      const [half] = await tx
        .select({ importId: transactions.importId })
        .from(transactions)
        .where(eq(transactions.id, halfId));
      if (half && half.importId === null) {
        await tx
          .update(transactions)
          .set({
            importId: bankImport.importId,
            importData: bankImport.importData,
            cleared: "cleared",
            updatedAt: new Date(),
          })
          .where(eq(transactions.id, halfId));
        imported = true;
      }
    }
  }
  return { id, counterpartId, imported };
}

/** Moves the schedule to its next occurrence, or deletes it when the series is over. */
export async function advance(tx: Tx, schedule: ScheduleRow, until?: string) {
  const next = until
    ? nextAfter(recurrenceOf(schedule), until)
    : nextOccurrence(recurrenceOf(schedule));
  if (next === null) {
    await tx.delete(scheduledTransactions).where(eq(scheduledTransactions.id, schedule.id));
    return null;
  }
  const [updated] = await tx
    .update(scheduledTransactions)
    .set({ nextDate: next })
    .where(eq(scheduledTransactions.id, schedule.id))
    .returning();
  return updated ?? null;
}

/**
 * Locks and returns the schedule if it still exists with the same next date (someone else may
 * have advanced or deleted it meanwhile). Waits for a concurrent writer.
 */
export async function lockSchedule(tx: Tx, workspaceId: string, id: string) {
  if (!z.uuid().safeParse(id).success) return undefined;
  const [row] = await tx
    .select()
    .from(scheduledTransactions)
    .where(
      and(eq(scheduledTransactions.workspaceId, workspaceId), eq(scheduledTransactions.id, id)),
    )
    .for("update");
  return row;
}

/** Enters all occurrences up to `today` of one schedule, in order; returns how many. */
async function materializeOne(tx: Tx, id: string, today: string): Promise<number> {
  const [schedule] = await tx
    .select()
    .from(scheduledTransactions)
    .where(and(eq(scheduledTransactions.id, id), lte(scheduledTransactions.nextDate, today)))
    // A run that holds the lock does the work; the others have nothing left to do.
    .for("update", { skipLocked: true });
  if (!schedule) return 0;
  const dates = occurrencesThrough(recurrenceOf(schedule), today);
  for (const date of dates) await enterOccurrence(tx, schedule, date);
  await advance(tx, schedule, today);
  return dates.length;
}

export interface MaterializeOptions {
  today: string;
  workspaceId?: string | undefined;
  scheduleId?: string | undefined;
  log?: MaterializeLogger | undefined;
}

/**
 * Enters every occurrence that is due (date ≤ today) as a transaction, catching up on missed
 * days. Idempotent and safe to run concurrently. Schedules of closed accounts wait (they catch up
 * when the account is open again); a schedule whose entry is rejected (e.g. the transfer target
 * was closed) is left untouched and logged, the others still run. Returns the number of
 * transactions entered.
 */
export async function materializeDue(
  db: Database,
  { today, workspaceId, scheduleId, log }: MaterializeOptions,
): Promise<number> {
  const target = db
    .select({ id: scheduledTransactions.id })
    .from(scheduledTransactions)
    .innerJoin(accounts, eq(accounts.id, scheduledTransactions.accountId))
    .where(
      and(
        lte(scheduledTransactions.nextDate, today),
        isNull(accounts.closedAt),
        workspaceId ? eq(scheduledTransactions.workspaceId, workspaceId) : undefined,
        scheduleId ? eq(scheduledTransactions.id, scheduleId) : undefined,
      ),
    )
    .orderBy(scheduledTransactions.nextDate, scheduledTransactions.createdAt);
  let entered = 0;
  for (const { id } of await target) {
    try {
      entered += await db.transaction((tx) => materializeOne(tx, id, today));
    } catch (error) {
      if (!(error instanceof TransferRejection)) throw error;
      log?.warn({ scheduleId: id, reason: error.failure.error }, "scheduled transaction skipped");
    }
  }
  return entered;
}

/**
 * {@link materializeDue} for the in-process timer and the cron job; never throws. Books the
 * interest of loan accounts (ADR 0029) and the return of investment accounts (ADR 0031) that is
 * due as well, after the scheduled payments.
 */
export async function materializeAll(
  db: Database,
  today: Today,
  log?: (MaterializeLogger & { error(obj: object, msg: string): void }) | undefined,
) {
  try {
    await materializeDue(db, { today: today(), log });
  } catch (error) {
    log?.error({ error }, "entering scheduled transactions failed");
  }
  await bookInterestAll(db, today, log);
  await bookReturnsAll(db, today, log);
}

/**
 * The next occurrences (not entered yet) of this account's schedules - as the source or the
 * target of a transfer - that the bank may have booked early: due within the next
 * {@link MATCH_WINDOW_DAYS} days. Locked, so a concurrent entry skips them.
 */
export async function pendingForAccount(tx: Tx, accountId: string, today: string) {
  return tx
    .select({ schedule: scheduledTransactions })
    .from(scheduledTransactions)
    .innerJoin(accounts, eq(accounts.id, scheduledTransactions.accountId))
    .where(
      and(
        or(
          eq(scheduledTransactions.accountId, accountId),
          eq(scheduledTransactions.transferAccountId, accountId),
        ),
        isNull(accounts.closedAt),
        sql`${scheduledTransactions.nextDate} between ${addDays(today, 1)} and ${addDays(today, MATCH_WINDOW_DAYS)}`,
      ),
    )
    .for("update", { of: scheduledTransactions, skipLocked: true })
    .then((rows) =>
      rows.map((r) => r.schedule).filter((s) => isPendingOccurrence(s.nextDate, today)),
    );
}
