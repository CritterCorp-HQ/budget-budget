/**
 * `/api/budgets/:budgetId/accounts/:accountId/loan`: the terms of a loan account and what the
 * loan screen needs to project it (docs/domain/loans.md, ADR 0029). The projection and the
 * planner themselves run in the web app on top of `@budget-budget/core`; this returns the terms,
 * the balance, where the open interest starts and the monthly payments from schedules.
 * Viewers read, editors write.
 */
import {
  BOOKING_FREQUENCIES,
  bookingDateOnOrBefore,
  MAX_RATE,
  PAYMENT_MODES,
  RATE_PERIODS,
} from "@budget-budget/core";
import { and, eq, isNotNull, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { authMiddleware, SessionEnv } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import {
  accounts,
  bankAccounts,
  loanTerms,
  scheduledTransactions,
  transactions,
} from "../db/schema.ts";
import { localToday, type Today } from "../lib/clock.ts";
import { minorUnits } from "../lib/schemas.ts";
import { jsonBody } from "../lib/validate.ts";
import { accrualFrom, lastBookingDate, scheduleOf } from "./booking.ts";

const day = z.number().int().min(1).max(31);

const putTerms = z
  .object({
    /** Millionths of a percent per `ratePeriod`: 3.45 % = 3450000. */
    interestRate: z.number().int().min(0).max(MAX_RATE),
    ratePeriod: z.enum(RATE_PERIODS),
    bookingFrequency: z.enum(BOOKING_FREQUENCIES),
    bookingDay: day,
    /** Default when the terms are first stored: on, unless the account is linked to a bank. */
    autoBooking: z.boolean().optional(),
    paymentMode: z.enum(PAYMENT_MODES),
    /** Annuity: monthly payment; principal: monthly principal. Positive minor units. */
    paymentAmount: minorUnits.positive().nullish(),
    paymentDay: day.default(1),
  })
  .refine(
    (t) =>
      (t.paymentMode === "schedules") ===
      (t.paymentAmount === null || t.paymentAmount === undefined),
    {
      message: "paymentAmount is required for annuity and principal, and not allowed for schedules",
    },
  );

export function loanRoutes({
  db,
  mw: { requireAccess, requireBudgetRole },
  today = localToday,
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
  today?: Today | undefined;
}) {
  const uuid = z.uuid();
  const notFound = { error: "not_found" as const };

  async function ownAccount(budgetId: string, id: string) {
    if (!uuid.safeParse(id).success) return undefined;
    const [row] = await db
      .select({
        id: accounts.id,
        type: accounts.type,
        onBudget: accounts.onBudget,
        closedAt: accounts.closedAt,
      })
      .from(accounts)
      .where(and(eq(accounts.budgetId, budgetId), eq(accounts.id, id)));
    return row;
  }

  /**
   * The schedules that pay into the loan, as the monthly payment of mode "from scheduled
   * payments": all must be monthly (every month) for the mode to be available.
   */
  async function paymentSchedules(budgetId: string, accountId: string) {
    const rows = await db
      .select({
        id: scheduledTransactions.id,
        nextDate: scheduledTransactions.nextDate,
        anchorDate: scheduledTransactions.anchorDate,
        unit: scheduledTransactions.frequencyUnit,
        interval: scheduledTransactions.frequencyInterval,
        amount: scheduledTransactions.amount,
      })
      .from(scheduledTransactions)
      .where(
        and(
          eq(scheduledTransactions.budgetId, budgetId),
          isNotNull(scheduledTransactions.transferAccountId),
          // Money flowing into the loan: from another account (outflow there) or entered in the
          // loan's own register (inflow here).
          or(
            and(
              eq(scheduledTransactions.transferAccountId, accountId),
              sql`${scheduledTransactions.amount} < 0`,
            ),
            and(
              eq(scheduledTransactions.accountId, accountId),
              sql`${scheduledTransactions.amount} > 0`,
            ),
          ),
        ),
      );
    const monthly = rows.filter((r) => r.unit === "month" && r.interval === 1);
    const first = [...monthly].sort((a, b) => a.nextDate.localeCompare(b.nextDate))[0];
    return {
      monthly: monthly.map((r) => ({
        id: r.id,
        amount: Math.abs(r.amount),
        nextDate: r.nextDate,
      })),
      /** Total per month, and the day of the one that comes first. */
      total: monthly.reduce((sum, r) => sum + Math.abs(r.amount), 0),
      day: first ? Number(first.anchorDate.slice(8, 10)) : null,
      /** Schedules that are not monthly: they make the mode unavailable. */
      otherCount: rows.length - monthly.length,
    };
  }

  const view = (row: typeof loanTerms.$inferSelect) => ({
    interestRate: row.interestRate,
    ratePeriod: row.ratePeriod,
    bookingFrequency: row.bookingFrequency,
    bookingDay: row.bookingDay,
    autoBooking: row.autoBooking,
    paymentMode: row.paymentMode,
    paymentAmount: row.paymentAmount,
    paymentDay: row.paymentDay,
    accrualStart: row.accrualStart,
  });

  async function loanView(
    budgetId: string,
    account: NonNullable<Awaited<ReturnType<typeof ownAccount>>>,
  ) {
    const now = today();
    const [terms] = await db.select().from(loanTerms).where(eq(loanTerms.accountId, account.id));
    const [balance] = await db
      .select({ sum: sql<number>`coalesce(sum(${transactions.amount}), 0)`.mapWith(Number) })
      .from(transactions)
      .where(and(eq(transactions.accountId, account.id), sql`${transactions.date} <= ${now}`));
    const [bank] = await db
      .select({ id: bankAccounts.id })
      .from(bankAccounts)
      .where(eq(bankAccounts.accountId, account.id));
    const schedules = await paymentSchedules(budgetId, account.id);
    let from: string | null = null;
    if (terms) {
      const regularly = bookingDateOnOrBefore(scheduleOf(terms), now);
      from = terms.autoBooking
        ? accrualFrom(terms, await lastBookingDate(db, account.id))
        : regularly;
    }
    return {
      today: now,
      closed: account.closedAt !== null,
      bankLinked: bank !== undefined,
      /** Balance including everything dated up to today (cleared or not); negative = debt. */
      balance: balance?.sum ?? 0,
      /** Where the interest not booked yet starts counting. */
      accruedFrom: from,
      terms: terms ? view(terms) : null,
      schedules,
    };
  }

  return new Hono<SessionEnv>()
    .use("*", requireAccess)
    .get("/:budgetId/accounts/:accountId/loan", requireBudgetRole("viewer"), async (c) => {
      const budgetId = c.get("budget").id;
      const account = await ownAccount(budgetId, c.req.param("accountId"));
      if (!account) return c.json(notFound, 404);
      if (account.type !== "loan") return c.json({ error: "not_a_loan" as const }, 400);
      return c.json(await loanView(budgetId, account));
    })
    .put(
      "/:budgetId/accounts/:accountId/loan",
      requireBudgetRole("editor"),
      jsonBody(putTerms),
      async (c) => {
        const budgetId = c.get("budget").id;
        const account = await ownAccount(budgetId, c.req.param("accountId"));
        if (!account) return c.json(notFound, 404);
        if (account.type !== "loan") return c.json({ error: "not_a_loan" as const }, 400);
        const input = c.req.valid("json");
        if (input.paymentMode === "schedules") {
          const schedules = await paymentSchedules(budgetId, account.id);
          if (schedules.monthly.length === 0 || schedules.otherCount > 0) {
            return c.json({ error: "schedules_unavailable" as const }, 409);
          }
        }
        const now = today();
        await db.transaction(async (tx) => {
          const [existing] = await tx
            .select()
            .from(loanTerms)
            .where(eq(loanTerms.accountId, account.id))
            .for("update");
          const [bank] = await tx
            .select({ id: bankAccounts.id })
            .from(bankAccounts)
            .where(eq(bankAccounts.accountId, account.id));
          const autoBooking = input.autoBooking ?? existing?.autoBooking ?? bank === undefined;
          const values = {
            interestRate: input.interestRate,
            ratePeriod: input.ratePeriod,
            bookingFrequency: input.bookingFrequency,
            bookingDay: input.bookingDay,
            autoBooking,
            paymentMode: input.paymentMode,
            paymentAmount: input.paymentMode === "schedules" ? null : (input.paymentAmount ?? null),
            paymentDay: input.paymentDay,
          };
          if (!existing) {
            await tx
              .insert(loanTerms)
              .values({ accountId: account.id, ...values, accrualStart: now });
          } else {
            // Switching automatic booking on starts counting today: what happened before was
            // booked by the bank or not at all, never retroactively by us.
            const restart = autoBooking && !existing.autoBooking;
            await tx
              .update(loanTerms)
              .set({ ...values, ...(restart && { accrualStart: now }) })
              .where(eq(loanTerms.accountId, account.id));
          }
        });
        return c.json(await loanView(budgetId, account));
      },
    );
}
