/**
 * `/api/workspaces/:workspaceId/accounts/:accountId/investment`: the terms of an investment or savings
 * account and what its screen needs to project it (docs/domain/investments.md, ADR 0031). The
 * projection and the simulator themselves run in the web app on top of `@budget-budget/core`;
 * this returns the terms, the balance, the history, the historical return, where the open return
 * starts and the monthly savings from schedules. Viewers read, editors write.
 */
import {
  BOOKING_FREQUENCIES,
  bookingDateOnOrBefore,
  CHURCH_TAX_RATES,
  historicalReturn,
  historicalVolatility,
  INVESTMENT_ACCOUNT_TYPES,
  impliedInflation,
  MAX_RATE,
  MAX_WITHDRAWAL_YEARS,
  realReturn,
  SAVINGS_MODES,
  TARGET_KINDS,
  TAX_KINDS,
} from "@budget-budget/core";
import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { incomingSchedules } from "../accounts/transfer-schedules.ts";
import type { authMiddleware, SessionEnv } from "../auth/middleware.ts";
import { loadBudgetSettings } from "../budget-settings/routes.ts";
import type { Database } from "../db/client.ts";
import {
  accounts,
  bankAccounts,
  investmentReturnBookings,
  investmentTerms,
  transactions,
  withdrawalPlans,
} from "../db/schema.ts";
import type { InflationRunner } from "../inflation/runner.ts";
import { loadRegion } from "../inflation/store.ts";
import { localToday, type Today } from "../lib/clock.ts";
import { calendarDate, minorUnits } from "../lib/schemas.ts";
import { jsonBody } from "../lib/validate.ts";
import { scheduleOf } from "../loans/booking.ts";
import { accrualFrom, lastReturnDate } from "./booking.ts";

const day = z.number().int().min(1).max(31);

const putTerms = z
  .object({
    /** Millionths of a percent, effective per year: 5 % = 5000000. Null: no expected return. */
    expectedReturn: z.number().int().min(0).max(MAX_RATE).nullable(),
    /** Millionths of a percent per year. Null: none; omitted: unchanged. */
    expectedVolatility: z.number().int().min(0).max(MAX_RATE).nullish(),
    bookingFrequency: z.enum(BOOKING_FREQUENCIES),
    bookingDay: day,
    /** Default when the terms are first stored: on, unless the account is linked to a bank. */
    autoBooking: z.boolean().optional(),
    savingsMode: z.enum(SAVINGS_MODES),
    /** Fixed mode: monthly savings in minor units, 0 allowed. */
    savingsAmount: minorUnits.min(0).nullish(),
    savingsDay: day.default(1),
    /** Yearly increase of the savings, millionths of a percent. Omitted: unchanged (none). */
    savingsGrowth: z.number().int().min(0).max(MAX_RATE).optional(),
    savingsGrowthMonth: z.number().int().min(1).max(12).optional(),
    targetKind: z.enum(TARGET_KINDS).default("default"),
    targetAmount: minorUnits.positive().nullish(),
    targetDate: calendarDate.nullish(),
    /** The target amount is meant in today's purchasing power. Omitted: unchanged (nominal). */
    targetReal: z.boolean().optional(),
  })
  .refine(
    (t) =>
      (t.savingsMode === "fixed") === (t.savingsAmount !== null && t.savingsAmount !== undefined),
    { message: "savingsAmount is required for fixed savings, and not allowed for schedules" },
  )
  .refine(
    (t) =>
      (t.targetKind === "amount") === (t.targetAmount !== null && t.targetAmount !== undefined) &&
      (t.targetKind === "date") === (t.targetDate !== null && t.targetDate !== undefined),
    { message: "targetAmount belongs to the target 'amount' and targetDate to 'date'" },
  );

const putWithdrawal = z
  .object({
    mode: z.enum(["amount", "duration"]),
    /** Per month after tax, minor units. */
    amount: minorUnits.positive().nullish(),
    years: z.number().int().min(1).max(MAX_WITHDRAWAL_YEARS).nullish(),
    startDate: calendarDate.nullable(),
    /** Null: the account's used return. */
    returnRate: z.number().int().min(0).max(MAX_RATE).nullable(),
    indexed: z.boolean(),
    taxKind: z.enum(TAX_KINDS),
    churchTax: z.literal(CHURCH_TAX_RATES),
    allowance: minorUnits.min(0),
    baseRate: z.number().int().min(0).max(MAX_RATE),
  })
  .refine(
    (p) =>
      (p.mode === "amount") === (p.amount !== null && p.amount !== undefined) &&
      (p.mode === "duration") === (p.years !== null && p.years !== undefined),
    { message: "amount belongs to the mode 'amount' and years to 'duration'" },
  );

const pad = (n: number) => String(n).padStart(2, "0");

export function investmentRoutes({
  db,
  mw: { requireAccess, requireWorkspaceRole },
  today = localToday,
  inflation,
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
  today?: Today | undefined;
  inflation: InflationRunner;
}) {
  const uuid = z.uuid();
  const notFound = { error: "not_found" as const };

  async function ownAccount(workspaceId: string, id: string) {
    if (!uuid.safeParse(id).success) return undefined;
    const [row] = await db
      .select({ id: accounts.id, type: accounts.type, closedAt: accounts.closedAt })
      .from(accounts)
      .where(and(eq(accounts.workspaceId, workspaceId), eq(accounts.id, id)));
    return row;
  }
  const isInvestment = (type: string) => INVESTMENT_ACCOUNT_TYPES.some((t) => t === type);

  const view = (row: typeof investmentTerms.$inferSelect) => ({
    expectedReturn: row.expectedReturn,
    expectedVolatility: row.expectedVolatility,
    bookingFrequency: row.bookingFrequency,
    bookingDay: row.bookingDay,
    autoBooking: row.autoBooking,
    savingsMode: row.savingsMode,
    savingsAmount: row.savingsAmount,
    savingsDay: row.savingsDay,
    savingsGrowth: row.savingsGrowth,
    savingsGrowthMonth: row.savingsGrowthMonth,
    targetKind: row.targetKind,
    targetAmount: row.targetAmount,
    targetDate: row.targetDate,
    targetPriceBasis: row.targetPriceBasis,
    accrualStart: row.accrualStart,
  });

  const planView = (row: typeof withdrawalPlans.$inferSelect) => ({
    mode: row.mode,
    amount: row.amount,
    years: row.years,
    startDate: row.startDate,
    returnRate: row.returnRate,
    indexed: row.indexed,
    taxKind: row.taxKind,
    churchTax: row.churchTax as (typeof CHURCH_TAX_RATES)[number],
    allowance: row.allowance,
    baseRate: row.baseRate,
  });

  /**
   * Every change of the balance is a contribution (a transfer or the starting balance) or a gain
   * (everything else), ADR 0031.
   */
  const isContribution = sql`(${transactions.transferTransactionId} is not null or ${transactions.startingBalance})`;

  async function investmentView(
    workspaceId: string,
    account: NonNullable<Awaited<ReturnType<typeof ownAccount>>>,
  ) {
    const now = today();
    const [terms] = await db
      .select()
      .from(investmentTerms)
      .where(eq(investmentTerms.accountId, account.id));
    const [bank] = await db
      .select({ id: bankAccounts.id })
      .from(bankAccounts)
      .where(eq(bankAccounts.accountId, account.id));

    const [plan] = await db
      .select()
      .from(withdrawalPlans)
      .where(eq(withdrawalPlans.accountId, account.id));

    // Per month and day: the change of the balance and the part that is contribution.
    const rows = await db
      .select({
        date: transactions.date,
        total: sql<number>`sum(${transactions.amount})`.mapWith(Number),
        contributed:
          sql<number>`coalesce(sum(${transactions.amount}) filter (where ${isContribution}), 0)`.mapWith(
            Number,
          ),
        // The value was updated: not a payment and not the estimate the app booked itself.
        valuation:
          sql<boolean>`bool_or(not ${isContribution} and ${investmentReturnBookings.transactionId} is null)`.mapWith(
            Boolean,
          ),
      })
      .from(transactions)
      .leftJoin(
        investmentReturnBookings,
        eq(investmentReturnBookings.transactionId, transactions.id),
      )
      .where(and(eq(transactions.accountId, account.id), sql`${transactions.date} <= ${now}`))
      .groupBy(transactions.date)
      .orderBy(transactions.date);

    let balance = 0;
    let contributed = 0;
    const flows: { date: string; amount: number }[] = [];
    const monthEnds = new Map<string, { contributed: number; balance: number }>();
    for (const row of rows) {
      balance += row.total;
      contributed += row.contributed;
      if (row.contributed !== 0) flows.push({ date: row.date, amount: row.contributed });
      monthEnds.set(row.date.slice(0, 7), { contributed, balance });
    }
    // One entry per month from the first transaction to this month (months without any carry on).
    const months: { month: string; contributed: number; balance: number }[] = [];
    const first = rows[0]?.date.slice(0, 7);
    if (first) {
      let [y = 0, m = 1] = first.split("-").map(Number);
      let carry = { contributed: 0, balance: 0 };
      const last = now.slice(0, 7);
      for (;;) {
        const key = `${y}-${pad(m)}`;
        carry = monthEnds.get(key) ?? carry;
        months.push({ month: key, ...carry });
        if (key >= last) break;
        m++;
        if (m > 12) {
          m = 1;
          y++;
        }
      }
    }

    const schedule = scheduleOf(terms ?? { bookingFrequency: "monthly" as const, bookingDay: 1 });
    const regularly = bookingDateOnOrBefore(schedule, now);
    const accruedFrom =
      terms?.autoBooking && terms.expectedReturn !== null
        ? accrualFrom(terms, await lastReturnDate(db, account.id))
        : regularly;
    const settings = await loadBudgetSettings(db, workspaceId);
    const prices = await loadRegion(db, settings.inflationRegion, now, inflation.enabled);
    // Never asked for yet (e.g. the default region right after an update).
    if (prices.status === "loading" && settings.inflationRegion) {
      await inflation.requestRegion(settings.inflationRegion);
    }
    const nominal = historicalReturn(flows, balance, now);
    // The index starts later than the account: no comparison over the whole history.
    const firstMonth = months[0]?.month;
    const dataStart = prices.index[0]?.month ?? null;
    const olderThanData = Boolean(firstMonth && dataStart && firstMonth < dataStart);
    const real =
      prices.status === "ok" && !olderThanData && nominal !== null
        ? realReturn(flows, balance, now, {
            rate: settings.expectedInflation,
            index: prices.index,
          })
        : null;

    return {
      today: now,
      closed: account.closedAt !== null,
      bankLinked: bank !== undefined,
      /** Everything dated up to today, cleared or not. */
      balance,
      /** Contributions minus withdrawals up to today; the rest of the balance is gain. */
      contributed,
      /** Per month, cumulative at the month's end, up to the current month. */
      months,
      /** Contributions (positive) and withdrawals (negative) by date, up to today. */
      contributions: flows,
      /** The budget's expected inflation, millionths of a percent per year. */
      expectedInflation: settings.expectedInflation,
      /** The price index of the budget's region, as far as there is one. */
      inflation: {
        region: settings.inflationRegion,
        ...prices,
        dataStart,
        olderThanData,
      },
      /** The historical return above inflation and the inflation that fits both. */
      realReturn:
        real === null || nominal === null
          ? null
          : { rate: real, inflation: impliedInflation(nominal, real) },
      /** The money-weighted return (effective, per year), null with less than a year of history. */
      historicalReturn: nominal,
      /** From the value history, null with too few values (ADR 0103). */
      historicalVolatility: historicalVolatility(rows),
      /** Where the return not booked yet starts counting. */
      accruedFrom,
      terms: terms ? view(terms) : null,
      withdrawalPlan: plan ? planView(plan) : null,
      schedules: await incomingSchedules(db, workspaceId, account.id),
    };
  }

  return new Hono<SessionEnv>()
    .use("*", requireAccess)
    .get(
      "/:workspaceId/accounts/:accountId/investment",
      requireWorkspaceRole("viewer"),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const account = await ownAccount(workspaceId, c.req.param("accountId"));
        if (!account) return c.json(notFound, 404);
        if (!isInvestment(account.type))
          return c.json({ error: "not_an_investment" as const }, 400);
        return c.json(await investmentView(workspaceId, account));
      },
    )
    .put(
      "/:workspaceId/accounts/:accountId/investment",
      requireWorkspaceRole("editor"),
      jsonBody(putTerms),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const account = await ownAccount(workspaceId, c.req.param("accountId"));
        if (!account) return c.json(notFound, 404);
        if (!isInvestment(account.type))
          return c.json({ error: "not_an_investment" as const }, 400);
        const input = c.req.valid("json");
        if (input.savingsMode === "schedules") {
          const schedules = await incomingSchedules(db, workspaceId, account.id);
          if (schedules.monthly.length === 0 || schedules.otherCount > 0) {
            return c.json({ error: "schedules_unavailable" as const }, 409);
          }
        }
        const now = today();
        await db.transaction(async (tx) => {
          const [existing] = await tx
            .select()
            .from(investmentTerms)
            .where(eq(investmentTerms.accountId, account.id))
            .for("update");
          const [bank] = await tx
            .select({ id: bankAccounts.id })
            .from(bankAccounts)
            .where(eq(bankAccounts.accountId, account.id));
          const autoBooking = input.autoBooking ?? existing?.autoBooking ?? bank === undefined;
          const targetAmount = input.targetKind === "amount" ? (input.targetAmount ?? null) : null;
          const real = input.targetReal ?? Boolean(existing?.targetPriceBasis);
          // The price basis stays until the amount or the switch changes.
          const targetPriceBasis =
            targetAmount === null || !real
              ? null
              : existing?.targetPriceBasis && existing.targetAmount === targetAmount
                ? existing.targetPriceBasis
                : now;
          const values = {
            expectedReturn: input.expectedReturn,
            expectedVolatility:
              input.expectedVolatility === undefined
                ? (existing?.expectedVolatility ?? null)
                : input.expectedVolatility,
            bookingFrequency: input.bookingFrequency,
            bookingDay: input.bookingDay,
            autoBooking,
            savingsMode: input.savingsMode,
            savingsAmount: input.savingsMode === "schedules" ? null : (input.savingsAmount ?? 0),
            savingsDay: input.savingsDay,
            savingsGrowth: input.savingsGrowth ?? existing?.savingsGrowth ?? 0,
            savingsGrowthMonth: input.savingsGrowthMonth ?? existing?.savingsGrowthMonth ?? 1,
            targetKind: input.targetKind,
            targetAmount,
            targetPriceBasis,
            targetDate: input.targetKind === "date" ? (input.targetDate ?? null) : null,
          };
          if (!existing) {
            await tx
              .insert(investmentTerms)
              .values({ accountId: account.id, ...values, accrualStart: now });
          } else {
            // Switching booking on, or storing the expected return for the first time, starts
            // counting today: what happened before was booked by the bank or not at all.
            const restart =
              (autoBooking && !existing.autoBooking) ||
              (input.expectedReturn !== null && existing.expectedReturn === null);
            await tx
              .update(investmentTerms)
              .set({ ...values, ...(restart && { accrualStart: now }) })
              .where(eq(investmentTerms.accountId, account.id));
          }
        });
        return c.json(await investmentView(workspaceId, account));
      },
    )
    .put(
      "/:workspaceId/accounts/:accountId/investment/withdrawal-plan",
      requireWorkspaceRole("editor"),
      jsonBody(putWithdrawal),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const account = await ownAccount(workspaceId, c.req.param("accountId"));
        if (!account) return c.json(notFound, 404);
        if (!isInvestment(account.type))
          return c.json({ error: "not_an_investment" as const }, 400);
        const input = c.req.valid("json");
        const values = { ...input, amount: input.amount ?? null, years: input.years ?? null };
        await db
          .insert(withdrawalPlans)
          .values({ accountId: account.id, ...values })
          .onConflictDoUpdate({ target: withdrawalPlans.accountId, set: values });
        return c.json(await investmentView(workspaceId, account));
      },
    );
}
