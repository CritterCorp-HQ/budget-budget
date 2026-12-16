/**
 * Automatic return booking of investment and savings accounts
 * (docs/adr/0031-investment-return-model.md). Runs where scheduled transactions are entered and
 * catches up every booking date that is due, like the interest booking of loans: each run locks
 * the account row and `investment_return_bookings` remembers every date that was dealt with.
 */
import {
  type BookingFrequency,
  dueBookings,
  formatRatePercent,
  INVESTMENT_ACCOUNT_TYPES,
  returnFor,
} from "@budget-budget/core";
import { and, eq, inArray, isNotNull, isNull, max, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import {
  accounts,
  categories,
  investmentReturnBookings,
  investmentTerms,
  transactions,
} from "../db/schema.ts";
import type { Today } from "../lib/clock.ts";
import { periodLabel, scheduleOf } from "../loans/booking.ts";
import { payeeByName, type Tx } from "../transactions/payees.ts";

/** The payee of return bookings (German, like the other generated texts). */
export const RETURN_PAYEE = "Rendite";

export interface ReturnBookingLogger {
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export type InvestmentTermsRow = typeof investmentTerms.$inferSelect;

/** "Rendite 10/2026 (5,00 % p.a.)": German, like the payee. */
export function returnMemo(
  terms: { bookingFrequency: BookingFrequency; expectedReturn: number },
  bookingDate: string,
): string {
  const rate = formatRatePercent(terms.expectedReturn, ",");
  return `Rendite ${periodLabel(terms.bookingFrequency, bookingDate)} (${rate} % p.a.)`;
}

/** The latest booking date that was dealt with, or null. */
export async function lastReturnDate(client: Pick<Database, "select">, accountId: string) {
  const [row] = await client
    .select({ date: max(investmentReturnBookings.bookingDate) })
    .from(investmentReturnBookings)
    .where(eq(investmentReturnBookings.accountId, accountId));
  return row?.date ?? null;
}

/** Where the return still to be booked starts: the later of the last booking and the accrual start. */
export const accrualFrom = (
  terms: Pick<InvestmentTermsRow, "accrualStart">,
  last: string | null,
) => (last && last > terms.accrualStart ? last : terms.accrualStart);

/** Books the return of one account up to `today`, in order. The caller's transaction holds the lock. */
async function bookAccount(tx: Tx, accountId: string, today: string): Promise<number> {
  await tx.execute(sql`select 1 from ${accounts} where ${accounts.id} = ${accountId} for update`);
  const [row] = await tx
    .select({
      workspaceId: accounts.workspaceId,
      onBudget: accounts.onBudget,
      terms: investmentTerms,
    })
    .from(accounts)
    .innerJoin(investmentTerms, eq(investmentTerms.accountId, accounts.id))
    .where(
      and(
        eq(accounts.id, accountId),
        inArray(accounts.type, [...INVESTMENT_ACCOUNT_TYPES]),
        isNull(accounts.closedAt),
        eq(investmentTerms.autoBooking, true),
        isNotNull(investmentTerms.expectedReturn),
      ),
    );
  if (!row || row.terms.expectedReturn === null) return 0;
  const { workspaceId, onBudget, terms } = row;
  const rate = row.terms.expectedReturn;
  const due = dueBookings(
    scheduleOf(terms),
    accrualFrom(terms, await lastReturnDate(tx, accountId)),
    today,
  );

  let booked = 0;
  for (const booking of due) {
    const [claimed] = await tx
      .insert(investmentReturnBookings)
      .values({ accountId, bookingDate: booking.date })
      .onConflictDoNothing()
      .returning({ id: investmentReturnBookings.id });
    if (!claimed) continue;
    // The balance at the end of the day before the booking date, earlier bookings included.
    const [sum] = await tx
      .select({ balance: sql<number>`coalesce(sum(${transactions.amount}), 0)`.mapWith(Number) })
      .from(transactions)
      .where(
        and(eq(transactions.accountId, accountId), sql`${transactions.date} < ${booking.date}`),
      );
    const gain = returnFor(Math.max(0, sum?.balance ?? 0), rate, booking.days);
    if (gain === 0) continue;
    const payeeId = await payeeByName(tx, workspaceId, RETURN_PAYEE);
    // Like the balance adjustment: the income category in an on-budget account.
    const [income] = onBudget
      ? await tx
          .select({ id: categories.id })
          .from(categories)
          .where(and(eq(categories.workspaceId, workspaceId), eq(categories.kind, "income")))
      : [];
    const [created] = await tx
      .insert(transactions)
      .values({
        accountId,
        date: booking.date,
        amount: gain,
        payeeId: payeeId ?? null,
        categoryId: income?.id ?? null,
        memo: returnMemo(
          { bookingFrequency: terms.bookingFrequency, expectedReturn: rate },
          booking.date,
        ),
      })
      .returning({ id: transactions.id });
    if (!created) throw new Error("return transaction insert returned nothing");
    await tx
      .update(investmentReturnBookings)
      .set({ transactionId: created.id })
      .where(eq(investmentReturnBookings.id, claimed.id));
    booked++;
  }
  return booked;
}

export interface BookReturnOptions {
  today: string;
  workspaceId?: string | undefined;
  accountId?: string | undefined;
  log?: ReturnBookingLogger | undefined;
}

/**
 * Books the return of every open investment or savings account with automatic booking and an
 * expected return whose booking dates are due (date ≤ today). Idempotent and safe to run
 * concurrently; a failing account is logged and doesn't stop the others. Returns the number of
 * return transactions booked.
 */
export async function bookDueReturns(
  db: Database,
  { today, workspaceId, accountId, log }: BookReturnOptions,
): Promise<number> {
  const candidates = await db
    .select({ id: accounts.id })
    .from(accounts)
    .innerJoin(investmentTerms, eq(investmentTerms.accountId, accounts.id))
    .where(
      and(
        inArray(accounts.type, [...INVESTMENT_ACCOUNT_TYPES]),
        isNull(accounts.closedAt),
        eq(investmentTerms.autoBooking, true),
        isNotNull(investmentTerms.expectedReturn),
        workspaceId ? eq(accounts.workspaceId, workspaceId) : undefined,
        accountId ? eq(accounts.id, accountId) : undefined,
      ),
    );
  let booked = 0;
  for (const { id } of candidates) {
    try {
      booked += await db.transaction((tx) => bookAccount(tx, id, today));
    } catch (error) {
      log?.error({ error, accountId: id }, "booking investment return failed");
    }
  }
  return booked;
}

/** {@link bookDueReturns} for the timer and the cron job; never throws. */
export async function bookReturnsAll(db: Database, today: Today, log?: ReturnBookingLogger) {
  try {
    await bookDueReturns(db, { today: today(), log });
  } catch (error) {
    log?.error({ error }, "booking investment return failed");
  }
}

/**
 * Moves the point the return counts from to `today` (never backwards), so that no return is
 * booked retroactively for a time the account was no investment account, closed, or booked by
 * the bank.
 */
export async function restartReturnAccrual(
  client: Pick<Database, "update">,
  accountId: string,
  today: string,
) {
  await client
    .update(investmentTerms)
    .set({ accrualStart: today })
    .where(
      and(
        eq(investmentTerms.accountId, accountId),
        sql`${investmentTerms.accrualStart} < ${today}`,
      ),
    );
}
