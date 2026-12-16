import { roundDiv } from "@budget-budget/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { accounts, transactionSplits, transactions } from "../db/schema.ts";
import { budgetWorld, json } from "../test/budget-world.ts";
import { createTestDatabase } from "../test/harness.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

interface Series {
  perMonth: number[];
  total: number;
  average: number;
}
interface Spending {
  months: string[];
  categories: (Series & {
    categoryId: string | null;
    name: string | null;
    groupName: string | null;
    shareBp: number;
  })[];
  total: Series;
}

async function setup(today?: () => string) {
  const world = await budgetWorld(database, { today });
  const ids = await world.seed(world.budget.id, { Fix: ["Miete"], Alltag: ["Essen", "Tanken"] });
  const [giro, spar, depot, card] = await database.db
    .insert(accounts)
    .values([
      { workspaceId: world.budget.id, name: "Giro", type: "checking", currency: "EUR" },
      { workspaceId: world.budget.id, name: "Spar", type: "savings", currency: "EUR" },
      {
        workspaceId: world.budget.id,
        name: "Depot",
        type: "investment",
        currency: "EUR",
        onBudget: false,
      },
      { workspaceId: world.budget.id, name: "Karte", type: "credit_card", currency: "EUR" },
    ])
    .returning({ id: accounts.id });
  if (!giro || !spar || !depot || !card) throw new Error("setup");
  const tx = async (accountId: string, date: string, amount: number, categoryId?: string) => {
    const [row] = await database.db
      .insert(transactions)
      .values({ accountId, date, amount, categoryId })
      .returning({ id: transactions.id });
    if (!row) throw new Error("tx");
    return row.id;
  };
  /** A transfer: two linked halves. */
  const transfer = async (
    from: string,
    to: string,
    date: string,
    amount: number,
    categoryId?: string,
  ) => {
    const out = await tx(from, date, -amount, categoryId);
    const into = await tx(to, date, amount);
    await database.db
      .update(transactions)
      .set({ transferTransactionId: into })
      .where(eq(transactions.id, out));
    await database.db
      .update(transactions)
      .set({ transferTransactionId: out })
      .where(eq(transactions.id, into));
  };
  const base = `/workspaces/${world.budget.id}/reports`;
  const spending = async (query: string) =>
    json<Spending>(await world.owner.get(`${base}/spending?${query}`));
  const range = "from=2026-09&to=2026-11";
  return {
    ...world,
    ids,
    giro: giro.id,
    spar: spar.id,
    depot: depot.id,
    card: card.id,
    tx,
    transfer,
    base,
    spending,
    range,
  };
}

describe("spending report", () => {
  it("adds up outflows minus refunds per category and month, filling empty months", async () => {
    const { spending, tx, giro, ids, range } = await setup();
    await tx(giro, "2026-09-03", -8000, ids.Essen);
    await tx(giro, "2026-11-05", -13000, ids.Essen);
    await tx(giro, "2026-11-06", 3000, ids.Essen); // refund
    await tx(giro, "2026-11-07", -4000, ids.Tanken);
    await tx(giro, "2026-08-31", -999, ids.Essen); // before the range
    await tx(giro, "2026-12-01", -999, ids.Essen); // after the range
    await tx(giro, "2026-11-01", 250000, ids.income); // income is not spending
    const r = await spending(range);
    expect(r.months).toEqual(["2026-09", "2026-10", "2026-11"]);
    expect(r.categories.map((c) => c.categoryId)).toEqual([ids.Essen, ids.Tanken]);
    expect(r.categories[0]).toMatchObject({
      name: "Essen",
      groupName: "Alltag",
      perMonth: [8000, 0, 10000],
      total: 18000,
      average: 6000,
      shareBp: 8182,
    });
    expect(r.total).toEqual({ perMonth: [8000, 0, 14000], total: 22000, average: 7333 });
  });

  it("reads the lines of splits, not the parent", async () => {
    const { spending, tx, giro, ids, range } = await setup();
    const parent = await tx(giro, "2026-10-10", -10000);
    await database.db.insert(transactionSplits).values([
      { transactionId: parent, amount: -7000, categoryId: ids.Essen, sortOrder: 0 },
      { transactionId: parent, amount: -4000, categoryId: ids.Tanken, sortOrder: 1 },
      { transactionId: parent, amount: 1000, categoryId: null, sortOrder: 2 },
    ]);
    const r = await spending(range);
    const byId = Object.fromEntries(r.categories.map((c) => [String(c.categoryId), c.total]));
    expect(byId).toEqual({ [ids.Essen]: 7000, [ids.Tanken]: 4000, null: -1000 });
    expect(r.total.total).toBe(10000);
  });

  it("shows uncategorized spending separately", async () => {
    const { spending, tx, giro, ids, range } = await setup();
    await tx(giro, "2026-10-10", -1500);
    await tx(giro, "2026-10-11", -500, ids.Essen);
    const r = await spending(range);
    const none = r.categories.find((c) => c.categoryId === null);
    expect(none).toMatchObject({ name: null, total: 1500 });
  });

  it("counts transfers to tracking accounts with a category, not between on-budget accounts", async () => {
    const { spending, transfer, giro, spar, depot, ids, range } = await setup();
    await transfer(giro, spar, "2026-10-02", 30000);
    await transfer(giro, depot, "2026-10-03", 20000, ids.Miete);
    const r = await spending(range);
    expect(r.categories.map((c) => [c.categoryId, c.total])).toEqual([[ids.Miete, 20000]]);
  });

  it("leaves out tracking accounts", async () => {
    const { spending, tx, depot, giro, ids, range } = await setup();
    await tx(depot, "2026-10-03", -50000, ids.Essen);
    await tx(giro, "2026-10-03", -100, ids.Essen);
    expect((await spending(range)).total.total).toBe(100);
  });

  it("filters by account and by category", async () => {
    const { spending, tx, giro, card, ids, range } = await setup();
    await tx(giro, "2026-10-03", -1000, ids.Essen);
    await tx(card, "2026-10-04", -2000, ids.Essen);
    await tx(card, "2026-10-05", -4000, ids.Tanken);
    await tx(card, "2026-10-06", -300);
    expect((await spending(`${range}&accountIds=${card}`)).total.total).toBe(6300);
    expect((await spending(`${range}&accountIds=${giro},${card}`)).total.total).toBe(7300);
    const onlyEssen = await spending(`${range}&categoryIds=${ids.Essen}`);
    expect(onlyEssen.categories.map((c) => c.categoryId)).toEqual([ids.Essen]);
    expect(onlyEssen.total.total).toBe(3000);
  });

  it("rejects bad ranges and ids", async () => {
    const { owner, base, ids, giro, createBudget, depot } = await setup();
    const get = (query: string) => owner.get(`${base}/spending?${query}`);
    expect((await get("from=2026-11&to=2026-09")).status).toBe(400);
    expect((await get("from=2010-01&to=2026-09")).status).toBe(400);
    expect((await get("from=2026-13&to=2026-09")).status).toBe(400);
    expect((await get("to=2026-09")).status).toBe(400);
    expect((await get("from=2026-09&to=2026-09&accountIds=nope")).status).toBe(400);
    expect((await get("from=2026-09&to=2026-09&categoryIds=nope")).status).toBe(400);
    expect((await get("from=2016-10&to=2026-09")).status).toBe(200);

    const other = await createBudget("Other");
    const otherIds = await (async () => {
      const [account] = await database.db
        .insert(accounts)
        .values({ workspaceId: other.id, name: "X", type: "checking", currency: "EUR" })
        .returning({ id: accounts.id });
      return account?.id ?? "";
    })();
    const foreign = await get(`from=2026-09&to=2026-09&accountIds=${otherIds}`);
    expect(foreign.status).toBe(400);
    expect(await json(foreign)).toEqual({ error: "invalid_reference" });
    const missing = await get(
      `from=2026-09&to=2026-09&accountIds=${giro},00000000-0000-4000-8000-000000000000`,
    );
    expect(missing.status).toBe(400);
    // The income category is not a spending category.
    expect((await get(`from=2026-09&to=2026-09&categoryIds=${ids.income}`)).status).toBe(400);
    expect(depot).toBeTruthy();
  });

  it("is readable for viewers and needs a login", async () => {
    const { join, client, base, range } = await setup();
    const viewer = await join("viewer", "viewer@example.com");
    expect((await viewer.get(`${base}/spending?${range}`)).status).toBe(200);
    expect((await viewer.get(`${base}/income-expense?${range}`)).status).toBe(200);
    expect((await viewer.get(`${base}/net-worth?${range}`)).status).toBe(200);
    expect((await client().get(`${base}/spending?${range}`)).status).toBe(401);
  });

  it("is not readable by outsiders", async () => {
    const { client, base, range } = await setup();
    const stranger = client();
    await stranger.signUp("stranger@example.com", "Sam").catch(() => undefined);
    const res = await stranger.get(`${base}/spending?${range}`);
    expect([401, 403, 404]).toContain(res.status);
  });
});

describe("income vs. expense", () => {
  it("compares income with spending per month", async () => {
    const { owner, base, tx, giro, spar, transfer, ids, range } = await setup();
    await tx(giro, "2026-09-01", 200000, ids.income);
    await tx(giro, "2026-10-01", 210000, ids.income);
    await tx(giro, "2026-10-05", -50000, ids.Miete);
    await tx(giro, "2026-10-06", -2000); // uncategorized counts as expense
    await tx(giro, "2026-11-05", 1000, ids.Essen); // refund exceeding spending
    await transfer(giro, spar, "2026-10-07", 99999);
    const r = await json<{
      months: string[];
      income: Series;
      expense: Series;
      net: Series;
    }>(await owner.get(`${base}/income-expense?${range}`));
    expect(r.income.perMonth).toEqual([200000, 210000, 0]);
    expect(r.expense.perMonth).toEqual([0, 52000, -1000]);
    expect(r.net.perMonth).toEqual([200000, 158000, 1000]);
    expect(r.net.total).toBe(359000);
    const filtered = await json<{ income: Series }>(
      await owner.get(`${base}/income-expense?${range}&accountIds=${spar}`),
    );
    expect(filtered.income.total).toBe(0);
  });
});

describe("net worth", () => {
  it("runs balances per month end across all accounts, tracking and closed included", async () => {
    const { owner, base, tx, giro, depot, card, spar, transfer, ids } = await setup();
    await tx(giro, "2026-07-15", 100000, ids.income); // before the range: opening balance
    await tx(depot, "2026-08-20", 40000);
    await tx(card, "2026-09-10", -30000, ids.Essen);
    await transfer(giro, spar, "2026-10-02", 25000); // moves money, net worth unchanged
    await tx(giro, "2026-11-30", -10000, ids.Miete);
    await tx(giro, "2026-12-01", -77777); // after the range
    await database.db.update(accounts).set({ closedAt: new Date() }).where(eq(accounts.id, depot));

    const r = await json<{
      points: { month: string; assets: number; debts: number; net: number }[];
      current: { month: string; net: number } | null;
    }>(await owner.get(`${base}/net-worth?from=2026-08&to=2026-11`));
    expect(r.points).toEqual([
      { month: "2026-08", assets: 140000, debts: 0, net: 140000 },
      { month: "2026-09", assets: 140000, debts: -30000, net: 110000 },
      { month: "2026-10", assets: 140000, debts: -30000, net: 110000 },
      { month: "2026-11", assets: 130000, debts: -30000, net: 100000 },
    ]);
    expect(r.current).toMatchObject({ month: "2026-11", net: 100000 });
  });

  it("splits assets and debts per account balance", async () => {
    const { owner, base, tx, giro, card } = await setup();
    await tx(giro, "2026-10-01", 5000);
    await tx(card, "2026-10-01", -1500);
    await tx(giro, "2026-11-01", -6000); // giro turns negative
    const r = await json<{ points: { assets: number; debts: number }[] }>(
      await owner.get(`${base}/net-worth?from=2026-10&to=2026-11`),
    );
    expect(r.points).toEqual([
      { month: "2026-10", assets: 5000, debts: -1500, net: 3500 },
      { month: "2026-11", assets: 0, debts: -2500, net: -2500 },
    ]);
  });

  it("rejects an invalid range", async () => {
    const { owner, base } = await setup();
    expect((await owner.get(`${base}/net-worth?from=2026-11&to=2026-10`)).status).toBe(400);
  });
});

describe("runway", () => {
  interface Value {
    available: number;
    averageSpending: number;
    days: number | null;
  }
  interface Runway {
    points: (Value & { month: string })[];
    current: Value & { date: string };
  }

  /** Budget started in September; today is in December. */
  async function runwaySetup() {
    const s = await setup(() => "2026-12-15");
    const { tx, transfer, giro, spar, depot, card, ids } = s;
    await tx(giro, "2026-09-01", 200000, ids.income);
    await tx(spar, "2026-09-01", 500000, ids.income); // savings are not part of the available money
    await tx(giro, "2026-09-10", -30000, ids.Essen);
    await tx(giro, "2026-10-10", -60000, ids.Essen);
    await transfer(giro, spar, "2026-10-05", 20000); // not spending
    await tx(giro, "2026-11-03", -30000, ids.Miete);
    await transfer(giro, depot, "2026-11-02", 10000, ids.Miete); // loan-like transfer: spending
    await tx(card, "2026-11-20", -5000, ids.Essen);
    await tx(giro, "2026-12-10", -15000); // current month: incomplete, never averaged
    await tx(giro, "2026-12-20", 99999); // after today
    const runway = async (query: string) =>
      json<Runway>(await s.owner.get(`${s.base}/runway?${query}`));
    return { ...s, runway };
  }

  it("runs the available money and the spending average per month end", async () => {
    const { runway } = await runwaySetup();
    const r = await runway("from=2026-08&to=2026-12");
    expect(r.points).toEqual([
      { month: "2026-08", available: 0, averageSpending: 0, days: null },
      { month: "2026-09", available: 170000, averageSpending: 30000, days: 172 },
      { month: "2026-10", available: 90000, averageSpending: 45000, days: 61 },
      { month: "2026-11", available: 45000, averageSpending: 45000, days: 30 },
      // December is today: the booking after today is not part of it
      { month: "2026-12", available: 30000, averageSpending: 45000, days: 20 },
    ]);
    expect(r.current).toEqual({
      date: "2026-12-15",
      available: 30000,
      averageSpending: 45000,
      days: 20,
    });
  });

  it("keeps spending over all accounts when the account filter changes the available money", async () => {
    const { runway, spar, giro, card } = await runwaySetup();
    // Only the savings account: 500 000 + the 200 transferred in, spending is still everything.
    const savings = await runway(`from=2026-11&to=2026-11&accountIds=${spar}`);
    expect(savings.points).toEqual([
      { month: "2026-11", available: 520000, averageSpending: 45000, days: 352 },
    ]);
    const giroOnly = await runway(`from=2026-11&to=2026-11&accountIds=${giro}`);
    expect(giroOnly.points[0]).toMatchObject({ available: 50000, averageSpending: 45000 });
    const both = await runway(`from=2026-11&to=2026-11&accountIds=${giro},${card}`);
    expect(both.points[0]?.available).toBe(45000);
  });

  it("excludes savings, investment and loan accounts by default, tracking accounts always", async () => {
    const { runway, depot, tx, giro, budget, ids } = await runwaySetup();
    await tx(depot, "2026-11-04", 777000, ids.income);
    // Default: giro + card only. The tracking account never counts, even if asked for.
    expect((await runway("from=2026-11&to=2026-11")).points[0]?.available).toBe(45000);
    expect((await runway(`from=2026-11&to=2026-11&accountIds=${depot}`)).points[0]).toMatchObject({
      available: 0,
      days: 0,
    });
    expect(
      (await runway(`from=2026-11&to=2026-11&accountIds=${depot},${giro}`)).points[0]?.available,
    ).toBe(50000);
    // On-budget investment and loan accounts are left out of the default as well.
    const [invest, loan] = await database.db
      .insert(accounts)
      .values([
        { workspaceId: budget.id, name: "ETF", type: "investment", currency: "EUR" },
        { workspaceId: budget.id, name: "Kredit", type: "loan", currency: "EUR" },
      ])
      .returning({ id: accounts.id });
    await tx(invest?.id ?? "", "2026-11-05", 100000, ids.income);
    await tx(loan?.id ?? "", "2026-11-06", -900000);
    expect((await runway("from=2026-11&to=2026-11")).points[0]?.available).toBe(45000);
    expect(
      (await runway(`from=2026-11&to=2026-11&accountIds=${loan?.id}`)).points[0]?.available,
    ).toBe(-900000);
  });

  it("counts closed accounts while they hold a balance", async () => {
    const { runway, card } = await runwaySetup();
    await database.db.update(accounts).set({ closedAt: new Date() }).where(eq(accounts.id, card));
    expect((await runway("from=2026-11&to=2026-11")).points[0]?.available).toBe(45000);
  });

  it("has no value without spending and 0 days without money", async () => {
    const { owner, base, tx, giro, ids } = await setup(() => "2026-12-15");
    const get = async (q: string) => json<Runway>(await owner.get(`${base}/runway?${q}`));
    expect((await get("from=2026-12&to=2026-12")).current).toEqual({
      date: "2026-12-15",
      available: 0,
      averageSpending: 0,
      days: null,
    });
    await tx(giro, "2026-10-01", 10000, ids.income);
    const r = await get("from=2026-10&to=2026-10");
    expect(r.points[0]).toMatchObject({ available: 10000, days: null });
    await tx(giro, "2026-10-02", -25000);
    expect((await get("from=2026-10&to=2026-10")).points[0]).toMatchObject({
      available: -15000,
      averageSpending: 25000,
      days: 0,
    });
  });

  it("averages fewer than 12 months for a young budget and at most 12 for an old one", async () => {
    const { owner, base, tx, giro } = await setup(() => "2026-12-15");
    const runway = async (q: string) => json<Runway>(await owner.get(`${base}/runway?${q}`));
    await tx(giro, "2025-01-01", 1000000);
    await tx(giro, "2025-10-05", -120000); // older than the window
    for (let month = 1; month <= 11; month++)
      await tx(giro, `2026-${String(month).padStart(2, "0")}-05`, -10000);
    const r = await runway("from=2026-11&to=2026-11");
    // window 2025-12 .. 2026-11: 11 * 100 over 12 months (December 2025 had nothing)
    expect(r.points[0]?.averageSpending).toBe(roundDiv(110000, 12));
    expect(r.current.averageSpending).toBe(roundDiv(110000, 12));
  });

  it("rejects bad ranges and ids", async () => {
    const { owner, base, createBudget } = await setup();
    const get = (query: string) => owner.get(`${base}/runway?${query}`);
    expect((await get("from=2026-11&to=2026-09")).status).toBe(400);
    expect((await get("from=2010-01&to=2026-09")).status).toBe(400);
    expect((await get("to=2026-09")).status).toBe(400);
    expect((await get("from=2026-09&to=2026-09&accountIds=nope")).status).toBe(400);
    const other = await createBudget("Other");
    const [account] = await database.db
      .insert(accounts)
      .values({ workspaceId: other.id, name: "X", type: "checking", currency: "EUR" })
      .returning({ id: accounts.id });
    const foreign = await get(`from=2026-09&to=2026-09&accountIds=${account?.id}`);
    expect(foreign.status).toBe(400);
    expect(await json(foreign)).toEqual({ error: "invalid_reference" });
  });

  it("is readable for viewers and needs a login", async () => {
    const { join, client, base, range } = await setup();
    const viewer = await join("viewer", "viewer@example.com");
    expect((await viewer.get(`${base}/runway?${range}`)).status).toBe(200);
    expect((await client().get(`${base}/runway?${range}`)).status).toBe(401);
  });
});
