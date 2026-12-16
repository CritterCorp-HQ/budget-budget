/**
 * Automatic interest booking of loan accounts (docs/adr/0029-loan-terms-and-interest-booking.md).
 *
 * Runs where scheduled transactions are entered (at server start and periodically) and catches up
 * every booking date that is due. Each run locks the account row, so concurrent runs book a date
 * once; `loan_interest_bookings` remembers every date that was dealt with, including those whose
 * transaction the user deleted afterwards.
 */
import {
  addDays,
  annualRate,
  type BookingFrequency,
  type BookingSchedule,
  dueBookings,
  formatRatePercent,
  interestFor,
  type RatePeriod,
} from "@budget-budget/core";
import { and, eq, isNull, max, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { accounts, loanInterestBookings, loanTerms, transactions } from "../db/schema.ts";
import type { Today } from "../lib/clock.ts";
import { payeeByName, type Tx } from "../transactions/payees.ts";

/** The payee of interest bookings (German, like the other generated texts). */
export const INTEREST_PAYEE = "Zinsen";

export interface BookingLogger {
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export type LoanTermsRow = typeof loanTerms.$inferSelect;

export const scheduleOf = (terms: {
  bookingFrequency: BookingFrequency;
  bookingDay: number;
}): BookingSchedule => ({ frequency: terms.bookingFrequency, day: terms.bookingDay });

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * "10/2026", "Q4/2026" or "2026": the period an interest booking covers, named after its last
 * day (the day before the booking date).
 */
export function periodLabel(frequency: BookingFrequency, bookingDate: string): string {
  const last = addDays(bookingDate, -1);
  const year = last.slice(0, 4);
  const month = Number(last.slice(5, 7));
  if (frequency === "yearly") return year;
  if (frequency === "quarterly") return `Q${Math.ceil(month / 3)}/${year}`;
  return `${pad(month)}/${year}`;
}

/** "Zinsen 10/2026 (3,45 % p.a.)": German, like the payee. */
export function interestMemo(
  terms: Pick<LoanTermsRow, "bookingFrequency" | "interestRate" | "ratePeriod">,
  bookingDate: string,
): string {
  const rate = formatRatePercent(terms.interestRate, ",");
  const per = terms.ratePeriod === "month" ? "p.m." : "p.a.";
  return `Zinsen ${periodLabel(terms.bookingFrequency, bookingDate)} (${rate} % ${per})`;
}

/** The latest booking date that was dealt with, or null. */
export async function lastBookingDate(client: Pick<Database, "select">, accountId: string) {
  const [row] = await client
    .select({ date: max(loanInterestBookings.bookingDate) })
    .from(loanInterestBookings)
    .where(eq(loanInterestBookings.accountId, accountId));
  return row?.date ?? null;
}

/** Where the interest still to be booked starts: the later of the last booking and the accrual start. */
export const accrualFrom = (terms: Pick<LoanTermsRow, "accrualStart">, last: string | null) =>
  last && last > terms.accrualStart ? last : terms.accrualStart;

/**
 * Books the interest of one account up to `today`, in order. Returns the number of transactions
 * booked. The caller's database transaction holds the account lock.
 */
async function bookAccount(tx: Tx, accountId: string, today: string): Promise<number> {
  await tx.execute(sql`select 1 from ${accounts} where ${accounts.id} = ${accountId} for update`);
  const [row] = await tx
    .select({ workspaceId: accounts.workspaceId, terms: loanTerms })
    .from(accounts)
    .innerJoin(loanTerms, eq(loanTerms.accountId, accounts.id))
    .where(
      and(
        eq(accounts.id, accountId),
        eq(accounts.type, "loan"),
        isNull(accounts.closedAt),
        eq(loanTerms.autoBooking, true),
      ),
    );
  if (!row) return 0;
  const { workspaceId, terms } = row;
  const rate = annualRate(terms.interestRate, terms.ratePeriod as RatePeriod);
  const due = dueBookings(
    scheduleOf(terms),
    accrualFrom(terms, await lastBookingDate(tx, accountId)),
    today,
  );

  let booked = 0;
  for (const booking of due) {
    const [claimed] = await tx
      .insert(loanInterestBookings)
      .values({ accountId, bookingDate: booking.date })
      .onConflictDoNothing()
      .returning({ id: loanInterestBookings.id });
    if (!claimed) continue;
    // The balance at the end of the day before the booking date, earlier bookings included.
    const [sum] = await tx
      .select({ balance: sql<number>`coalesce(sum(${transactions.amount}), 0)`.mapWith(Number) })
      .from(transactions)
      .where(
        and(eq(transactions.accountId, accountId), sql`${transactions.date} < ${booking.date}`),
      );
    const debt = Math.max(0, -(sum?.balance ?? 0));
    const interest = interestFor(debt, rate, booking.days);
    if (interest === 0) continue;
    const payeeId = await payeeByName(tx, workspaceId, INTEREST_PAYEE);
    const [created] = await tx
      .insert(transactions)
      .values({
        accountId,
        date: booking.date,
        amount: -interest,
        payeeId: payeeId ?? null,
        memo: interestMemo(terms, booking.date),
      })
      .returning({ id: transactions.id });
    if (!created) throw new Error("interest transaction insert returned nothing");
    await tx
      .update(loanInterestBookings)
      .set({ transactionId: created.id })
      .where(eq(loanInterestBookings.id, claimed.id));
    booked++;
  }
  return booked;
}

export interface BookInterestOptions {
  today: string;
  workspaceId?: string | undefined;
  accountId?: string | undefined;
  log?: BookingLogger | undefined;
}

/**
 * Books the interest of every open loan account with automatic booking whose booking dates are
 * due (date ≤ today). Idempotent and safe to run concurrently; a failing account is logged and
 * doesn't stop the others. Returns the number of interest transactions booked.
 */
export async function bookDueInterest(
  db: Database,
  { today, workspaceId, accountId, log }: BookInterestOptions,
): Promise<number> {
  const candidates = await db
    .select({ id: accounts.id })
    .from(accounts)
    .innerJoin(loanTerms, eq(loanTerms.accountId, accounts.id))
    .where(
      and(
        eq(accounts.type, "loan"),
        isNull(accounts.closedAt),
        eq(loanTerms.autoBooking, true),
        workspaceId ? eq(accounts.workspaceId, workspaceId) : undefined,
        accountId ? eq(accounts.id, accountId) : undefined,
      ),
    );
  let booked = 0;
  for (const { id } of candidates) {
    try {
      booked += await db.transaction((tx) => bookAccount(tx, id, today));
    } catch (error) {
      log?.error({ error, accountId: id }, "booking loan interest failed");
    }
  }
  return booked;
}

/** {@link bookDueInterest} for the timer and the cron job; never throws. */
export async function bookInterestAll(db: Database, today: Today, log?: BookingLogger) {
  try {
    await bookDueInterest(db, { today: today(), log });
  } catch (error) {
    log?.error({ error }, "booking loan interest failed");
  }
}

/**
 * Moves the point the interest counts from to `today` (never backwards), so that no interest is
 * booked retroactively for a time the account was no loan, closed, or booked by the bank.
 */
export async function restartAccrual(
  client: Pick<Database, "update">,
  accountId: string,
  today: string,
) {
  await client
    .update(loanTerms)
    .set({ accrualStart: today })
    .where(and(eq(loanTerms.accountId, accountId), sql`${loanTerms.accrualStart} < ${today}`));
}
