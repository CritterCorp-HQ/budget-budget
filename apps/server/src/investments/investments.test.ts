/** Investment and savings accounts (docs/adr/0031-investment-return-model.md): terms and return booking. */
import { returnFor } from "@budget-budget/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  accounts,
  categories,
  investmentReturnBookings,
  investmentTerms,
  transactions,
} from "../db/schema.ts";
import { materializeAll } from "../scheduled/materialize.ts";
import { createTestDatabase } from "../test/harness.ts";
import { createWorld, json, type World } from "../test/world.ts";
import { bookDueReturns, returnMemo } from "./booking.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

let now = "2026-10-12";
beforeEach(() => {
  now = "2026-10-12";
});
const world = () => createWorld(database, { today: () => now });

interface View {
  today: string;
  closed: boolean;
  balance: number;
  contributed: number;
  months: { month: string; contributed: number; balance: number }[];
  historicalReturn: number | null;
  historicalVolatility: number | null;
  contributions: { date: string; amount: number }[];
  expectedInflation: number;
  accruedFrom: string;
  terms: {
    expectedReturn: number | null;
    expectedVolatility: number | null;
    bookingFrequency: string;
    bookingDay: number;
    autoBooking: boolean;
    savingsMode: string;
    savingsAmount: number | null;
    savingsDay: number;
    savingsGrowth: number;
    savingsGrowthMonth: number;
    targetKind: string;
    targetAmount: number | null;
    targetDate: string | null;
    targetPriceBasis: string | null;
    accrualStart: string;
  } | null;
  schedules: { monthly: unknown[]; total: number; day: number | null; otherCount: number };
}

const terms = (overrides: Record<string, unknown> = {}) => ({
  expectedReturn: 5_000_000,
  bookingFrequency: "monthly",
  bookingDay: 1,
  savingsMode: "fixed",
  savingsAmount: 10_000,
  savingsDay: 1,
  targetKind: "default",
  ...overrides,
});

async function setup(w: World, { onBudget }: { onBudget?: boolean } = {}) {
  const base = `/workspaces/${w.home}`;
  const mk = async (name: string, type: string, extra: Record<string, unknown> = {}) =>
    (await json<{ id: string }>(await w.owner.post(`${base}/accounts`, { name, type, ...extra })))
      .id;
  return {
    base,
    checking: await mk("Giro", "checking", {
      startingBalance: { amount: 5_000_000, date: "2024-01-01" },
    }),
    depot: await mk("Depot", "investment", {
      ...(onBudget !== undefined && { onBudget }),
      startingBalance: { amount: 1_000_000, date: "2025-01-01" },
    }),
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;

const put = (w: World, s: Setup, body: Record<string, unknown> = terms(), id = s.depot) =>
  w.owner.put(`${s.base}/accounts/${id}/investment`, body);
const view = async (w: World, s: Setup, id = s.depot) =>
  json<View>(await w.owner.get(`${s.base}/accounts/${id}/investment`));
const rowsOf = (accountId: string) =>
  database.db
    .select()
    .from(transactions)
    .where(eq(transactions.accountId, accountId))
    .orderBy(transactions.date, transactions.createdAt);
const book = (w: World, today = now) => bookDueReturns(database.db, { today, workspaceId: w.home });
const returnRows = async (s: Setup) => (await rowsOf(s.depot)).filter((r) => !r.startingBalance);

describe("investment terms routes", () => {
  it("has none until stored, then returns them", async () => {
    const w = await world();
    const s = await setup(w);
    expect(await view(w, s)).toMatchObject({
      balance: 1_000_000,
      contributed: 1_000_000,
      terms: null,
      accruedFrom: "2026-10-01",
      // Only the starting balance, 21 months ago: nothing earned yet.
      historicalReturn: 0,
    });
    expect((await put(w, s)).status).toBe(200);
    const stored = await view(w, s);
    expect(stored.terms).toEqual({
      expectedReturn: 5_000_000,
      expectedVolatility: null,
      bookingFrequency: "monthly",
      bookingDay: 1,
      autoBooking: true,
      savingsMode: "fixed",
      savingsAmount: 10_000,
      savingsDay: 1,
      savingsGrowth: 0,
      savingsGrowthMonth: 1,
      targetKind: "default",
      targetAmount: null,
      targetDate: null,
      targetPriceBasis: null,
      accrualStart: "2026-10-12",
    });
    expect(stored.accruedFrom).toBe("2026-10-12");
  });

  it("stores the yearly increase of the savings and keeps it when a request omits it", async () => {
    const w = await world();
    const s = await setup(w);
    expect(
      (await put(w, s, terms({ savingsGrowth: 3_000_000, savingsGrowthMonth: 4 }))).status,
    ).toBe(200);
    await put(w, s);
    expect((await view(w, s)).terms).toMatchObject({
      savingsGrowth: 3_000_000,
      savingsGrowthMonth: 4,
    });
    await put(w, s, terms({ savingsGrowth: 0 }));
    expect((await view(w, s)).terms).toMatchObject({ savingsGrowth: 0, savingsGrowthMonth: 4 });
    expect((await put(w, s, terms({ savingsGrowth: -1 }))).status).toBe(400);
    expect((await put(w, s, terms({ savingsGrowthMonth: 13 }))).status).toBe(400);
  });

  it("keeps the price basis of a target in purchasing power until it changes", async () => {
    const w = await world();
    const s = await setup(w);
    const target = (targetAmount: number, targetReal?: boolean) =>
      terms({
        targetKind: "amount",
        targetAmount,
        ...(targetReal !== undefined && { targetReal }),
      });
    const basis = async () => (await view(w, s)).terms?.targetPriceBasis;

    await put(w, s, target(5_000_000));
    expect(await basis()).toBeNull();
    await put(w, s, target(5_000_000, true));
    expect(await basis()).toBe("2026-10-12");
    await database.db.update(investmentTerms).set({ targetPriceBasis: "2026-01-15" });
    // Neither saving again nor omitting the switch moves it.
    await put(w, s, target(5_000_000, true));
    await put(w, s, target(5_000_000));
    expect(await basis()).toBe("2026-01-15");
    await put(w, s, target(6_000_000, true));
    expect(await basis()).toBe("2026-10-12");
    await put(w, s, target(6_000_000, false));
    expect(await basis()).toBeNull();
    await put(w, s, target(6_000_000, true));
    await put(w, s);
    expect(await basis()).toBeNull();
  });

  it("returns the budget's expected inflation and the dated contributions", async () => {
    const w = await world();
    const s = await setup(w);
    await w.owner.patch(`${s.base}/budget-settings/inflation`, { expectedInflation: 3_000_000 });
    expect(await view(w, s)).toMatchObject({
      expectedInflation: 3_000_000,
      contributions: [{ date: "2025-01-01", amount: 1_000_000 }],
    });
  });

  it("stores the plan target and validates it", async () => {
    const w = await world();
    const s = await setup(w);
    expect((await put(w, s, terms({ targetKind: "amount", targetAmount: 5_000_000 }))).status).toBe(
      200,
    );
    expect((await view(w, s)).terms).toMatchObject({
      targetKind: "amount",
      targetAmount: 5_000_000,
    });
    expect((await put(w, s, terms({ targetKind: "date", targetDate: "2035-01-01" }))).status).toBe(
      200,
    );
    expect((await view(w, s)).terms).toMatchObject({
      targetKind: "date",
      targetAmount: null,
      targetDate: "2035-01-01",
    });
    for (const bad of [
      { expectedReturn: -1 },
      { expectedReturn: 100_000_001 },
      { bookingDay: 32 },
      { savingsAmount: -1 },
      { savingsAmount: null },
      { savingsMode: "schedules", savingsAmount: 100 },
      { targetKind: "amount" },
      { targetKind: "amount", targetAmount: 0 },
      { targetKind: "date" },
      { targetKind: "date", targetDate: "soon" },
      { targetKind: "default", targetAmount: 100 },
    ]) {
      expect((await put(w, s, terms(bad))).status).toBe(400);
    }
  });

  it("accepts no expected return and zero savings", async () => {
    const w = await world();
    const s = await setup(w);
    expect((await put(w, s, terms({ expectedReturn: null, savingsAmount: 0 }))).status).toBe(200);
    expect((await view(w, s)).terms).toMatchObject({ expectedReturn: null, savingsAmount: 0 });
  });

  it("works for savings accounts and nothing else", async () => {
    const w = await world();
    const s = await setup(w);
    const savings = (
      await json<{ id: string }>(
        await w.owner.post(`${s.base}/accounts`, { name: "Tagesgeld", type: "savings" }),
      )
    ).id;
    expect((await put(w, s, terms(), savings)).status).toBe(200);
    expect((await put(w, s, terms(), s.checking)).status).toBe(400);
    expect((await w.owner.get(`${s.base}/accounts/${s.checking}/investment`)).status).toBe(400);
    const missing = "00000000-0000-4000-8000-000000000000";
    expect((await put(w, s, terms(), missing)).status).toBe(404);
    expect((await w.owner.get(`${s.base}/accounts/nope/investment`)).status).toBe(404);
  });

  it("lets viewers read and editors write, and hides it from outsiders", async () => {
    const w = await world();
    const s = await setup(w);
    const url = `${s.base}/accounts/${s.depot}/investment`;
    expect((await w.viewer.get(url)).status).toBe(200);
    expect((await w.viewer.put(url, terms())).status).toBe(403);
    expect((await w.editor.put(url, terms())).status).toBe(200);
    expect((await w.outsider.get(url)).status).toBe(404);
  });

  it("restarts counting when the expected return is stored for the first time", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s, terms({ expectedReturn: null }));
    now = "2026-11-03";
    await put(w, s, terms());
    expect((await view(w, s)).terms?.accrualStart).toBe("2026-11-03");
    now = "2026-12-01";
    await put(w, s, terms({ expectedReturn: 4_000_000 }));
    expect((await view(w, s)).terms?.accrualStart).toBe("2026-11-03");
  });

  it("deletes the terms with the account", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s);
    await database.db.delete(accounts).where(eq(accounts.id, s.depot));
    expect(await database.db.select().from(investmentTerms)).toEqual([]);
  });
});

describe("withdrawal plan", () => {
  const plan = (overrides: Record<string, unknown> = {}) => ({
    mode: "amount",
    amount: 100_000,
    startDate: "2030-01-01",
    returnRate: null,
    indexed: true,
    taxKind: "equity",
    churchTax: 0,
    allowance: 100_000,
    baseRate: 3_200_000,
    ...overrides,
  });
  const url = (s: Setup, id = s.depot) => `${s.base}/accounts/${id}/investment/withdrawal-plan`;

  it("is saved and replaced, also without investment terms", async () => {
    const w = await world();
    const s = await setup(w);
    const stored = async () =>
      json<{ withdrawalPlan: Record<string, unknown> | null }>(
        await w.owner.get(`${s.base}/accounts/${s.depot}/investment`),
      );
    expect((await stored()).withdrawalPlan).toBeNull();
    expect((await w.owner.put(url(s), plan())).status).toBe(200);
    expect((await stored()).withdrawalPlan).toEqual({ ...plan(), years: null });
    await w.owner.put(url(s), plan({ mode: "duration", amount: null, years: 25 }));
    expect((await stored()).withdrawalPlan).toMatchObject({ amount: null, years: 25 });
  });

  it("validates the input, the role and the account type", async () => {
    const w = await world();
    const s = await setup(w);
    for (const bad of [
      { amount: null },
      { years: 10 },
      { amount: 0 },
      { churchTax: 7 },
      { mode: "duration", amount: null, years: 61 },
    ]) {
      expect((await w.owner.put(url(s), plan(bad))).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await w.viewer.put(url(s), plan())).status).toBe(403);
    expect((await w.outsider.put(url(s), plan())).status).toBe(404);
    expect((await w.owner.put(url(s, s.checking), plan())).status).toBe(400);
  });
});

describe("contributions and gain", () => {
  it("counts transfers and the starting balance as contributions, the rest as gain", async () => {
    const w = await world();
    const s = await setup(w);
    // 200 € from the checking account (a transfer), 30 € of dividends and a 5 € fee.
    expect(
      (
        await w.owner.post(`${s.base}/transactions`, {
          accountId: s.depot,
          date: "2026-03-10",
          amount: 20_000,
          transferAccountId: s.checking,
        })
      ).status,
    ).toBe(201);
    await database.db.insert(transactions).values([
      { accountId: s.depot, date: "2026-03-20", amount: 3_000 },
      { accountId: s.depot, date: "2026-04-02", amount: -500 },
      { accountId: s.depot, date: "2026-11-02", amount: 99_000 },
    ]);
    const v = await view(w, s);
    expect(v.balance).toBe(1_000_000 + 20_000 + 3_000 - 500);
    expect(v.contributed).toBe(1_020_000);
    const march = v.months.find((m) => m.month === "2026-03");
    expect(march).toEqual({ month: "2026-03", contributed: 1_020_000, balance: 1_023_000 });
    // Months without a transaction carry on; the list ends with the current month.
    expect(v.months.find((m) => m.month === "2026-06")).toMatchObject({ balance: 1_022_500 });
    expect(v.months.at(-1)?.month).toBe("2026-10");
    expect(v.months[0]).toEqual({ month: "2025-01", contributed: 1_000_000, balance: 1_000_000 });
  });

  it("calculates the volatility from value updates, not from its own return bookings", async () => {
    const w = await world();
    const s = await setup(w);
    // Twelve monthly values of 2025, swinging.
    for (let month = 2; month <= 13; month++) {
      const date = month > 12 ? "2026-01-01" : `2025-${String(month).padStart(2, "0")}-01`;
      const res = await w.owner.post(`${s.base}/transactions`, {
        accountId: s.depot,
        date,
        amount: month % 2 ? -30_000 : 30_000,
      });
      expect(res.status).toBe(201);
    }
    const volatility = (await view(w, s)).historicalVolatility ?? 0;
    expect(volatility).toBeGreaterThan(8_000_000);
    expect(volatility).toBeLessThan(13_000_000);
    // Booked returns are estimates: they add no value updates.
    await put(w, s);
    await book(w, "2027-02-01");
    expect((await view(w, s)).historicalVolatility).toBe(volatility);
  });

  it("calculates the historical return from a year of history", async () => {
    const w = await world();
    const s = await setup(w);
    // 10.000 € in January 2025, now worth 11.000 € after 1 year and 9 months.
    await database.db
      .insert(transactions)
      .values({ accountId: s.depot, date: "2026-06-01", amount: 100_000 });
    const rate = (await view(w, s)).historicalReturn;
    expect(rate).not.toBeNull();
    expect(rate).toBeGreaterThan(4_000_000);
    expect(rate).toBeLessThan(7_000_000);
  });
});

describe("return booking", () => {
  it("books nothing before the first booking date and without an expected return", async () => {
    const w = await world();
    const s = await setup(w);
    expect(await book(w)).toBe(0);
    await put(w, s);
    expect(await book(w)).toBe(0);
    await put(w, s, terms({ expectedReturn: null }), s.depot);
    now = "2026-12-05";
    expect(await book(w)).toBe(0);
    expect(await returnRows(s)).toEqual([]);
  });

  it("books pro rata on the first date, then regularly and compounding", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s);
    now = "2026-12-01";
    expect(await book(w)).toBe(2);
    const rows = await returnRows(s);
    expect(rows.map((r) => r.date)).toEqual(["2026-11-01", "2026-12-01"]);
    // 12 Oct → 1 Nov is 19 days in 30/360 (12th → 1st).
    const first = returnFor(1_000_000, 5_000_000, 19);
    const second = returnFor(1_000_000 + first, 5_000_000, 30);
    expect(rows.map((r) => r.amount)).toEqual([first, second]);
    expect(rows[0]).toMatchObject({
      approved: true,
      cleared: "uncleared",
      categoryId: null,
      memo: returnMemo({ bookingFrequency: "monthly", expectedReturn: 5_000_000 }, "2026-11-01"),
    });
    expect(rows[0]?.memo).toBe("Rendite 10/2026 (5 % p.a.)");
    // Nothing more on a second run.
    expect(await book(w)).toBe(0);
  });

  it("catches up missed dates in order", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s);
    now = "2027-01-15";
    expect(await book(w)).toBe(3);
    expect((await returnRows(s)).map((r) => r.date)).toEqual([
      "2026-11-01",
      "2026-12-01",
      "2027-01-01",
    ]);
  });

  it("does not book a deleted booking again", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s);
    now = "2026-11-02";
    await book(w);
    const [row] = await returnRows(s);
    await database.db.delete(transactions).where(eq(transactions.id, row?.id as string));
    expect(await book(w)).toBe(0);
    expect(await returnRows(s)).toEqual([]);
    const [done] = await database.db.select().from(investmentReturnBookings);
    expect(done).toMatchObject({ bookingDate: "2026-11-01", transactionId: null });
  });

  it("flags return bookings in the transaction list", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s);
    now = "2026-11-02";
    await book(w);
    const list = await json<{
      transactions: { payeeName: string | null; returnBooking: boolean }[];
    }>(await w.owner.get(`${s.base}/transactions?accountId=${s.depot}`));
    const booked = list.transactions.filter((t) => t.returnBooking);
    expect(booked).toHaveLength(1);
    expect(booked[0]?.payeeName).toBe("Rendite");
  });

  it("books nothing for a balance of zero or less, but remembers the period", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s);
    await database.db
      .insert(transactions)
      .values({ accountId: s.depot, date: "2026-10-20", amount: -1_000_000 });
    now = "2026-11-02";
    expect(await book(w)).toBe(0);
    expect(await database.db.select().from(investmentReturnBookings)).toHaveLength(1);
  });

  it("books quarterly on the chosen day", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s, terms({ bookingFrequency: "quarterly", bookingDay: 15 }));
    now = "2027-01-20";
    await book(w);
    const rows = await returnRows(s);
    expect(rows.map((r) => r.date)).toEqual(["2026-10-15", "2027-01-15"]);
    expect(rows[1]?.memo).toBe("Rendite Q1/2027 (5 % p.a.)");
  });

  it("uses the income category in an on-budget account", async () => {
    const w = await world();
    const s = await setup(w, { onBudget: true });
    await put(w, s);
    now = "2026-11-02";
    await book(w);
    const [income] = await database.db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.kind, "income"));
    expect((await returnRows(s))[0]?.categoryId).toBe(income?.id);
  });

  it("does not book for closed accounts, other types or with the toggle off", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s, terms({ autoBooking: false }));
    now = "2026-12-05";
    expect(await book(w)).toBe(0);
    await put(w, s, terms({ autoBooking: true }));
    await database.db
      .update(accounts)
      .set({ closedAt: new Date() })
      .where(eq(accounts.id, s.depot));
    expect(await book(w)).toBe(0);
    await database.db
      .update(accounts)
      .set({ closedAt: null, type: "checking" })
      .where(eq(accounts.id, s.depot));
    expect(await book(w)).toBe(0);
  });

  it("restarts counting when the type changes back or the account is reopened", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s);
    await w.owner.patch(`${s.base}/accounts/${s.depot}`, { type: "checking" });
    now = "2026-12-20";
    await w.owner.patch(`${s.base}/accounts/${s.depot}`, { type: "investment" });
    expect((await view(w, s)).terms?.accrualStart).toBe("2026-12-20");
    expect(await book(w)).toBe(0);
    now = "2027-02-10";
    await w.owner.post(`${s.base}/accounts/${s.depot}/close`, {});
    now = "2027-04-10";
    await w.owner.post(`${s.base}/accounts/${s.depot}/reopen`, {});
    expect((await view(w, s)).terms?.accrualStart).toBe("2027-04-10");
  });

  it("runs together with the scheduled transactions", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s);
    now = "2026-11-02";
    await materializeAll(database.db, () => now);
    expect(await returnRows(s)).toHaveLength(1);
  });
});

describe("savings from scheduled transactions", () => {
  it("sums the monthly schedules into the account", async () => {
    const w = await world();
    const s = await setup(w);
    const mode = terms({ savingsMode: "schedules", savingsAmount: undefined });
    expect(await (await put(w, s, mode)).json()).toEqual({ error: "schedules_unavailable" });
    for (const [date, amount] of [
      ["2026-10-20", -30_000],
      ["2026-10-15", -20_000],
    ] as const) {
      const res = await w.owner.post(`${s.base}/scheduled-transactions`, {
        accountId: s.checking,
        transferAccountId: s.depot,
        date,
        amount,
        frequency: { unit: "month", interval: 1 },
      });
      expect(res.status).toBe(201);
    }
    expect((await view(w, s)).schedules).toMatchObject({ total: 50_000, day: 15, otherCount: 0 });
    expect((await put(w, s, mode)).status).toBe(200);
    expect((await view(w, s)).terms).toMatchObject({
      savingsMode: "schedules",
      savingsAmount: null,
    });
  });
});
