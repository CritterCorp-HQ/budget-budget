/** Loan accounts (docs/adr/0029-loan-terms-and-interest-booking.md): terms and interest booking. */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  accounts,
  bankAccounts,
  bankConnections,
  bankProviderCredentials,
  loanInterestBookings,
  loanTerms,
  payees,
  transactions,
} from "../db/schema.ts";
import { materializeAll } from "../scheduled/materialize.ts";
import { createTestDatabase } from "../test/harness.ts";
import { createWorld, json, type World } from "../test/world.ts";
import { bookDueInterest, interestMemo, periodLabel } from "./booking.ts";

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
  bankLinked: boolean;
  balance: number;
  accruedFrom: string | null;
  terms: {
    interestRate: number;
    ratePeriod: string;
    bookingFrequency: string;
    bookingDay: number;
    autoBooking: boolean;
    paymentMode: string;
    paymentAmount: number | null;
    paymentDay: number;
    accrualStart: string;
  } | null;
  schedules: {
    monthly: { id: string; amount: number; nextDate: string }[];
    total: number;
    day: number | null;
    otherCount: number;
  };
}

const terms = (overrides: Record<string, unknown> = {}) => ({
  interestRate: 3_450_000,
  ratePeriod: "year",
  bookingFrequency: "monthly",
  bookingDay: 1,
  paymentMode: "annuity",
  paymentAmount: 50_000,
  paymentDay: 1,
  ...overrides,
});

async function setup(w: World, { onBudget }: { onBudget?: boolean } = {}) {
  const base = `/budgets/${w.home}`;
  const mk = async (name: string, type: string, extra: Record<string, unknown> = {}) =>
    (await json<{ id: string }>(await w.owner.post(`${base}/accounts`, { name, type, ...extra })))
      .id;
  return {
    base,
    checking: await mk("Giro", "checking"),
    loan: await mk("Darlehen", "loan", {
      ...(onBudget !== undefined && { onBudget }),
      startingBalance: { amount: -1_000_000, date: "2026-01-01" },
    }),
    other: await mk("Sparbuch", "savings"),
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;

const put = (w: World, s: Setup, body: Record<string, unknown> = terms(), id = s.loan) =>
  w.owner.put(`${s.base}/accounts/${id}/loan`, body);
const view = async (w: World, s: Setup, id = s.loan) =>
  json<View>(await w.owner.get(`${s.base}/accounts/${id}/loan`));
const rowsOf = (accountId: string) =>
  database.db
    .select()
    .from(transactions)
    .where(eq(transactions.accountId, accountId))
    .orderBy(transactions.date, transactions.createdAt);
const book = (w: World, today = now) => bookDueInterest(database.db, { today, budgetId: w.home });
const interestRows = async (s: Setup) => (await rowsOf(s.loan)).filter((r) => !r.startingBalance);

describe("loan terms routes", () => {
  it("has none until stored, then returns them with the balance", async () => {
    const w = await world();
    const s = await setup(w);
    expect(await view(w, s)).toMatchObject({
      today: "2026-10-12",
      closed: false,
      bankLinked: false,
      balance: -1_000_000,
      accruedFrom: null,
      terms: null,
      schedules: { monthly: [], total: 0, day: null, otherCount: 0 },
    });
    const res = await put(w, s);
    expect(res.status).toBe(200);
    const stored = await view(w, s);
    expect(stored.terms).toEqual({
      interestRate: 3_450_000,
      ratePeriod: "year",
      bookingFrequency: "monthly",
      bookingDay: 1,
      autoBooking: true,
      paymentMode: "annuity",
      paymentAmount: 50_000,
      paymentDay: 1,
      accrualStart: "2026-10-12",
    });
    // Interest counts from the day the terms were stored.
    expect(stored.accruedFrom).toBe("2026-10-12");
  });

  it("updates the terms and keeps the point the interest counts from", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s);
    now = "2026-11-20";
    expect((await put(w, s, terms({ interestRate: 4_000_000, bookingDay: 15 }))).status).toBe(200);
    expect((await view(w, s)).terms).toMatchObject({
      interestRate: 4_000_000,
      bookingDay: 15,
      accrualStart: "2026-10-12",
    });
  });

  it("only counts balance dated up to today", async () => {
    const w = await world();
    const s = await setup(w);
    await database.db
      .insert(transactions)
      .values({ accountId: s.loan, date: "2026-10-13", amount: 10_000 });
    expect((await view(w, s)).balance).toBe(-1_000_000);
  });

  it("validates the terms", async () => {
    const w = await world();
    const s = await setup(w);
    for (const bad of [
      { interestRate: -1 },
      { interestRate: 100_000_001 },
      { interestRate: 1.5 },
      { bookingDay: 0 },
      { bookingDay: 32 },
      { paymentDay: 32 },
      { bookingFrequency: "weekly" },
      { paymentMode: "annuity", paymentAmount: null },
      { paymentMode: "annuity", paymentAmount: 0 },
      { paymentMode: "principal", paymentAmount: undefined },
      { paymentMode: "schedules", paymentAmount: 100 },
    ]) {
      expect((await put(w, s, terms(bad))).status).toBe(400);
    }
    expect(await view(w, s)).toMatchObject({ terms: null });
  });

  it("accepts a rate per month and a zero rate", async () => {
    const w = await world();
    const s = await setup(w);
    expect((await put(w, s, terms({ ratePeriod: "month", interestRate: 250_000 }))).status).toBe(
      200,
    );
    expect((await put(w, s, terms({ interestRate: 0 }))).status).toBe(200);
  });

  it("is for loan accounts only", async () => {
    const w = await world();
    const s = await setup(w);
    expect((await put(w, s, terms(), s.checking)).status).toBe(400);
    expect((await w.owner.get(`${s.base}/accounts/${s.checking}/loan`)).status).toBe(400);
    const missing = "00000000-0000-4000-8000-000000000000";
    expect((await put(w, s, terms(), missing)).status).toBe(404);
    expect((await w.owner.get(`${s.base}/accounts/${missing}/loan`)).status).toBe(404);
    expect((await w.owner.get(`${s.base}/accounts/nope/loan`)).status).toBe(404);
  });

  it("lets viewers read and editors write, and hides it from outsiders", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s);
    expect((await w.viewer.get(`${s.base}/accounts/${s.loan}/loan`)).status).toBe(200);
    expect((await w.viewer.put(`${s.base}/accounts/${s.loan}/loan`, terms())).status).toBe(403);
    expect((await w.editor.put(`${s.base}/accounts/${s.loan}/loan`, terms())).status).toBe(200);
    expect((await w.outsider.get(`${s.base}/accounts/${s.loan}/loan`)).status).toBe(404);
    expect((await w.outsider.put(`${s.base}/accounts/${s.loan}/loan`, terms())).status).toBe(404);
  });

  it("defaults automatic booking off for a bank-linked account", async () => {
    const w = await world();
    const s = await setup(w);
    const [credentials] = await database.db
      .insert(bankProviderCredentials)
      .values({ budgetId: w.home, applicationId: "app", privateKeySealed: "x" })
      .returning({ id: bankProviderCredentials.id });
    const [connection] = await database.db
      .insert(bankConnections)
      .values({
        budgetId: w.home,
        credentialsId: credentials?.id as string,
        aspspName: "Bank",
        aspspCountry: "DE",
      })
      .returning({ id: bankConnections.id });
    await database.db.insert(bankAccounts).values({
      connectionId: connection?.id as string,
      remoteUid: "uid",
      accountId: s.loan,
    });
    expect((await view(w, s)).bankLinked).toBe(true);
    await put(w, s);
    expect((await view(w, s)).terms?.autoBooking).toBe(false);
    // Switching it on starts counting today.
    now = "2026-11-03";
    await put(w, s, terms({ autoBooking: true }));
    expect((await view(w, s)).terms).toMatchObject({
      autoBooking: true,
      accrualStart: "2026-11-03",
    });
    // Switching it off keeps the date, back on moves it again.
    now = "2026-11-10";
    await put(w, s, terms({ autoBooking: false }));
    expect((await view(w, s)).terms?.accrualStart).toBe("2026-11-03");
    now = "2026-11-20";
    await put(w, s, terms({ autoBooking: true }));
    expect((await view(w, s)).terms?.accrualStart).toBe("2026-11-20");
  });

  it("keeps the toggle when the terms are edited without it", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s, terms({ autoBooking: false }));
    await put(w, s, terms({ interestRate: 1_000_000 }));
    expect((await view(w, s)).terms?.autoBooking).toBe(false);
  });

  it("deletes the terms with the account", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s);
    await database.db.delete(accounts).where(eq(accounts.id, s.loan));
    expect(await database.db.select().from(loanTerms)).toEqual([]);
  });
});

describe("payments from scheduled transactions", () => {
  async function schedule(w: World, s: Setup, body: Record<string, unknown> = {}) {
    const res = await w.owner.post(`${s.base}/scheduled-transactions`, {
      accountId: s.checking,
      transferAccountId: s.loan,
      date: "2026-10-15",
      amount: -40_000,
      frequency: { unit: "month", interval: 1 },
      ...body,
    });
    expect(res.status).toBe(201);
    return json<{ schedule: { id: string } }>(res);
  }

  it("sums the monthly schedules into the loan and takes the day of the first", async () => {
    const w = await world();
    const s = await setup(w);
    await schedule(w, s, { date: "2026-10-20", amount: -30_000 });
    await schedule(w, s, { date: "2026-10-15", amount: -40_000, endDate: "2027-01-01" });
    // From the loan's own register (an inflow there), and an unrelated one that doesn't count.
    await schedule(w, s, {
      accountId: s.loan,
      transferAccountId: s.other,
      date: "2026-10-25",
      amount: 5_000,
    });
    await schedule(w, s, { transferAccountId: s.other, amount: -99_000 });
    const { schedules } = await view(w, s);
    expect(schedules.total).toBe(75_000);
    expect(schedules.day).toBe(15);
    expect(schedules.monthly).toHaveLength(3);
    expect(schedules.otherCount).toBe(0);
  });

  it("offers the mode only with monthly schedules and nothing else", async () => {
    const w = await world();
    const s = await setup(w);
    const mode = terms({ paymentMode: "schedules", paymentAmount: undefined });
    expect(await (await put(w, s, mode)).json()).toEqual({ error: "schedules_unavailable" });
    await schedule(w, s);
    expect((await put(w, s, mode)).status).toBe(200);
    expect((await view(w, s)).terms).toMatchObject({
      paymentMode: "schedules",
      paymentAmount: null,
    });
    await schedule(w, s, { frequency: { unit: "week", interval: 1 } });
    expect((await view(w, s)).schedules.otherCount).toBe(1);
    expect((await put(w, s, mode)).status).toBe(409);
    // Another mode is still fine.
    expect((await put(w, s)).status).toBe(200);
  });

  it("treats every-two-months and one-off schedules as not monthly", async () => {
    const w = await world();
    const s = await setup(w);
    await schedule(w, s, { frequency: { unit: "month", interval: 2 } });
    await schedule(w, s, { frequency: { unit: "once", interval: 1 } });
    expect((await view(w, s)).schedules).toMatchObject({ monthly: [], otherCount: 2 });
  });
});

describe("interest booking", () => {
  it("books nothing before the first booking date and without terms", async () => {
    const w = await world();
    const s = await setup(w);
    expect(await book(w)).toBe(0);
    await put(w, s);
    expect(await book(w)).toBe(0);
    expect(await interestRows(s)).toEqual([]);
  });

  it("books the first period pro rata from the day the terms were stored", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s);
    now = "2026-11-01";
    expect(await book(w)).toBe(1);
    const [booking] = await interestRows(s);
    // 10,000.00 at 3.45 % for 19 days (Oct 12 -> Nov 1, 30/360): 18.21 -> 1821 minor units.
    expect(booking).toMatchObject({
      date: "2026-11-01",
      amount: -1821,
      categoryId: null,
      approved: true,
      cleared: "uncleared",
      memo: "Zinsen 10/2026 (3,45 % p.a.)",
    });
    const [payee] = await database.db
      .select()
      .from(payees)
      .where(eq(payees.id, booking?.payeeId ?? ""));
    expect(payee?.name).toBe("Zinsen");
    expect((await view(w, s)).balance).toBe(-1_000_000 - 1821);
  });

  it("books a full month on the balance of the day before, compounding", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s);
    now = "2026-12-01";
    expect(await book(w)).toBe(2);
    const rows = await interestRows(s);
    expect(rows.map((r) => [r.date, r.amount, r.memo])).toEqual([
      ["2026-11-01", -1821, "Zinsen 10/2026 (3,45 % p.a.)"],
      // 10,018.21 at 3.45 % / 12 = 28.80 (28.802..).
      ["2026-12-01", -2880, "Zinsen 11/2026 (3,45 % p.a.)"],
    ]);
  });

  it("ignores transactions on the booking day itself", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s, terms({ interestRate: 12_000_000 }));
    await database.db
      .insert(transactions)
      .values({ accountId: s.loan, date: "2026-11-01", amount: 500_000 });
    now = "2026-11-01";
    await book(w);
    // Balance at the end of Oct 31: -10,000.00; 12 % for 19 days = 63.33.
    expect((await interestRows(s)).find((r) => r.memo?.startsWith("Zinsen"))?.amount).toBe(-6333);
  });

  it("is idempotent", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s);
    now = "2026-12-15";
    expect(await book(w)).toBe(2);
    expect(await book(w)).toBe(0);
    await Promise.all([book(w), book(w)]);
    expect(await interestRows(s)).toHaveLength(2);
    expect(await database.db.select().from(loanInterestBookings)).toHaveLength(2);
  });

  it("catches up missed booking dates in order, each on its own balance", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s);
    now = "2027-03-05";
    expect(await book(w)).toBe(5);
    const rows = await interestRows(s);
    expect(rows.map((r) => r.date)).toEqual([
      "2026-11-01",
      "2026-12-01",
      "2027-01-01",
      "2027-02-01",
      "2027-03-01",
    ]);
    // The debt grows from booking to booking.
    const amounts = rows.map((r) => -r.amount);
    expect(amounts[2]).toBeGreaterThan(amounts[1] ?? 0);
  });

  it("does not recreate a deleted booking", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s);
    now = "2026-11-02";
    await book(w);
    const [booking] = await interestRows(s);
    expect((await w.owner.delete(`${s.base}/transactions/${booking?.id}`)).status).toBe(204);
    expect(await interestRows(s)).toEqual([]);
    expect(await book(w)).toBe(0);
    expect(await interestRows(s)).toEqual([]);
    // The date is still remembered, without a transaction.
    expect(await database.db.select().from(loanInterestBookings)).toMatchObject([
      { bookingDate: "2026-11-01", transactionId: null },
    ]);
  });

  it("books on edited balances and keeps an edited booking", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s);
    now = "2026-11-02";
    await book(w);
    const [booking] = await interestRows(s);
    expect(
      (await w.owner.patch(`${s.base}/transactions/${booking?.id}`, { amount: -2000 })).status,
    ).toBe(200);
    now = "2026-12-02";
    await book(w);
    const rows = await interestRows(s);
    expect(rows.map((r) => r.amount)).toEqual([-2000, -2881]);
  });

  it("marks interest bookings in the transaction list", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s);
    now = "2026-11-02";
    await book(w);
    const list = await json<{ transactions: { memo: string; interest: boolean }[] }>(
      await w.owner.get(`${s.base}/transactions?accountId=${s.loan}`),
    );
    expect(list.transactions.map((t) => [t.memo, t.interest])).toEqual([
      ["Zinsen 10/2026 (3,45 % p.a.)", true],
      ["", false],
    ]);
  });

  it("books nothing for a paid-off loan, but remembers the period", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s);
    await database.db
      .insert(transactions)
      .values({ accountId: s.loan, date: "2026-10-20", amount: 1_000_000 });
    now = "2026-11-02";
    expect(await book(w)).toBe(0);
    expect(await interestRows(s)).toHaveLength(1);
    expect(await database.db.select().from(loanInterestBookings)).toHaveLength(1);
    // A credit balance isn't charged either.
    await database.db
      .insert(transactions)
      .values({ accountId: s.loan, date: "2026-11-15", amount: 5_000 });
    now = "2026-12-02";
    expect(await book(w)).toBe(0);
  });

  it("books nothing when the interest rounds to zero", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s, terms({ interestRate: 1_000_000 }));
    await database.db
      .insert(transactions)
      .values({ accountId: s.loan, date: "2026-10-13", amount: 999_500 });
    now = "2026-11-02";
    expect(await book(w)).toBe(0);
  });

  it("respects the toggle", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s, terms({ autoBooking: false }));
    now = "2027-01-15";
    expect(await book(w)).toBe(0);
    expect(await interestRows(s)).toEqual([]);
    // Turned on later, it starts from that day, not from the terms' creation.
    await put(w, s, terms({ autoBooking: true }));
    now = "2027-02-01";
    expect(await book(w)).toBe(1);
    const [row] = await interestRows(s);
    // 16 days (Jan 15 -> Feb 1, 30/360).
    expect(row).toMatchObject({ date: "2027-02-01", amount: -1533 });
  });

  it("skips closed accounts and doesn't charge for the time they were closed", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s);
    expect((await w.owner.post(`${s.base}/accounts/${s.loan}/close`)).status).toBe(200);
    now = "2027-01-10";
    expect(await book(w)).toBe(0);
    expect((await w.owner.post(`${s.base}/accounts/${s.loan}/reopen`)).status).toBe(200);
    expect((await view(w, s)).terms?.accrualStart).toBe("2027-01-10");
    expect(await book(w)).toBe(0);
    now = "2027-02-01";
    expect(await book(w)).toBe(1);
    expect((await interestRows(s))[0]?.date).toBe("2027-02-01");
  });

  it("stops when the type changes away and restarts when it changes back", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s);
    now = "2026-11-02";
    await book(w);
    expect((await w.owner.patch(`${s.base}/accounts/${s.loan}`, { type: "other" })).status).toBe(
      200,
    );
    now = "2027-01-20";
    expect(await book(w)).toBe(0);
    expect((await w.owner.get(`${s.base}/accounts/${s.loan}/loan`)).status).toBe(400);
    // The terms are kept.
    expect(await database.db.select().from(loanTerms)).toHaveLength(1);
    expect((await w.owner.patch(`${s.base}/accounts/${s.loan}`, { type: "loan" })).status).toBe(
      200,
    );
    const restored = await view(w, s);
    expect(restored.terms).toMatchObject({ interestRate: 3_450_000, accrualStart: "2027-01-20" });
    expect(await book(w)).toBe(0);
    now = "2027-02-01";
    expect(await book(w)).toBe(1);
    expect((await interestRows(s)).map((r) => r.date)).toEqual(["2026-11-01", "2027-02-01"]);
  });

  it("handles quarterly and yearly bookings and a monthly rate", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s, terms({ bookingFrequency: "quarterly", bookingDay: 1 }));
    now = "2027-04-20";
    expect(await book(w)).toBe(2);
    expect((await interestRows(s)).map((r) => [r.date, r.memo])).toEqual([
      ["2027-01-01", "Zinsen Q4/2026 (3,45 % p.a.)"],
      ["2027-04-01", "Zinsen Q1/2027 (3,45 % p.a.)"],
    ]);

    await database.db
      .delete(transactions)
      .where(and(eq(transactions.accountId, s.loan), eq(transactions.startingBalance, false)));
    await database.db.delete(loanInterestBookings);
    await database.db
      .update(loanTerms)
      .set({
        bookingFrequency: "yearly",
        bookingDay: 1,
        ratePeriod: "month",
        interestRate: 250_000,
        accrualStart: "2026-01-01",
      });
    now = "2027-01-02";
    expect(await book(w)).toBe(1);
    const [yearly] = await interestRows(s);
    // 0.25 % per month = 3 % per year on 10,000.00 for 360 days.
    expect(yearly).toMatchObject({
      date: "2027-01-01",
      amount: -30_000,
      memo: "Zinsen 2026 (0,25 % p.m.)",
    });
  });

  it("books interest on on-budget loans uncategorized, without touching other accounts", async () => {
    const w = await world();
    const s = await setup(w, { onBudget: true });
    await put(w, s);
    now = "2026-11-02";
    await book(w);
    expect((await interestRows(s))[0]).toMatchObject({ categoryId: null, amount: -1821 });
    expect(await rowsOf(s.checking)).toEqual([]);
  });

  it("books for every budget when run for all", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s);
    now = "2026-11-02";
    await materializeAll(database.db, () => now);
    expect(await interestRows(s)).toHaveLength(1);
  });

  it("only books accounts of the budget asked for", async () => {
    const w = await world();
    const s = await setup(w);
    await put(w, s);
    now = "2026-11-02";
    expect(await bookDueInterest(database.db, { today: now, budgetId: w.other })).toBe(0);
    expect(await bookDueInterest(database.db, { today: now, accountId: s.loan })).toBe(1);
  });
});

describe("texts", () => {
  it("names the period after its last day", () => {
    expect(periodLabel("monthly", "2026-11-01")).toBe("10/2026");
    expect(periodLabel("monthly", "2027-01-01")).toBe("12/2026");
    expect(periodLabel("quarterly", "2027-01-01")).toBe("Q4/2026");
    expect(periodLabel("quarterly", "2026-07-01")).toBe("Q2/2026");
    expect(periodLabel("yearly", "2027-01-01")).toBe("2026");
  });
  it("shows the rate in German", () => {
    expect(
      interestMemo(
        { bookingFrequency: "monthly", interestRate: 3_450_000, ratePeriod: "year" },
        "2026-11-01",
      ),
    ).toBe("Zinsen 10/2026 (3,45 % p.a.)");
    expect(
      interestMemo(
        { bookingFrequency: "monthly", interestRate: 5_000_000, ratePeriod: "month" },
        "2026-11-01",
      ),
    ).toBe("Zinsen 10/2026 (5 % p.m.)");
  });
});
