import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { accounts, transactions } from "../db/schema.ts";
import { budgetWorld, json } from "../test/budget-world.ts";
import { createTestDatabase } from "../test/harness.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

interface Summary {
  month: string;
  categories: Record<string, { assigned: number; activity: number; available: number }>;
  income: number;
  assigned: number;
  activity: number;
  available: number;
  overspent: number;
  readyToAssign: number;
  uncategorized: { count: number; sum: number };
}

async function setup() {
  const world = await budgetWorld(database);
  const ids = await world.seed(world.budget.id, { Fix: ["Miete"], Alltag: ["Essen", "Tanken"] });
  const [giro, depot] = await database.db
    .insert(accounts)
    .values([
      { workspaceId: world.budget.id, name: "Giro", type: "checking", currency: "EUR" },
      {
        workspaceId: world.budget.id,
        name: "Depot",
        type: "investment",
        currency: "EUR",
        onBudget: false,
      },
    ])
    .returning({ id: accounts.id });
  if (!giro || !depot) throw new Error("setup");
  const tx = (accountId: string, date: string, amount: number, categoryId?: string) =>
    database.db.insert(transactions).values({ accountId, date, amount, categoryId });
  const base = `/workspaces/${world.budget.id}/months`;
  const month = async (key: string) => json<Summary>(await world.owner.get(`${base}/${key}`));
  const assign = (key: string, categoryId: string, assigned: number) =>
    world.owner.request("PUT", `${base}/${key}/categories/${categoryId}`, { assigned });
  return { ...world, ids, giro: giro.id, depot: depot.id, tx, base, month, assign };
}

describe("month summary", () => {
  it("is all zero for a fresh budget, with a row per category", async () => {
    const { month, ids } = await setup();
    const m = await month("2026-11");
    expect(m).toMatchObject({ month: "2026-11", income: 0, readyToAssign: 0, overspent: 0 });
    expect(Object.keys(m.categories).sort()).toEqual([ids.Miete, ids.Essen, ids.Tanken].sort());
    expect(m.uncategorized).toEqual({ count: 0, sum: 0 });
  });

  it("adds up income, assignments, activity and carry-over end to end", async () => {
    const { month, assign, tx, giro, depot, ids } = await setup();
    // Income: 2000 in October, 2500 in November (on budget); tracking account income is ignored.
    await tx(giro, "2026-10-28", 200000, ids.income);
    await tx(giro, "2026-11-01", 250000, ids.income);
    await tx(depot, "2026-11-01", 999999, ids.income);
    // Spending: Essen 80 in Oct, 130 in Nov; Tanken 40 in Nov; tracking account spending ignored.
    await tx(giro, "2026-10-10", -8000, ids.Essen);
    await tx(giro, "2026-11-05", -13000, ids.Essen);
    await tx(giro, "2026-11-06", -4000, ids.Tanken);
    await tx(depot, "2026-11-06", -50000, ids.Essen);
    // Uncategorized (to review): one on-budget, one tracking (ignored), one transfer-like (ignored).
    await tx(giro, "2026-11-07", -1500);
    await tx(depot, "2026-11-07", -700);

    await assign("2026-10", ids.Essen, 10000);
    await assign("2026-11", ids.Essen, 5000);
    await assign("2026-11", ids.Miete, 90000);

    const oct = await month("2026-10");
    expect(oct.categories[ids.Essen]).toMatchObject({
      assigned: 10000,
      activity: -8000,
      available: 2000,
    });
    expect(oct.income).toBe(200000);
    // October's RTA: income up to Oct 2000 minus everything assigned (also November): 2000-1050
    expect(oct.readyToAssign).toBe(200000 - 105000);

    const nov = await month("2026-11");
    expect(nov.categories[ids.Essen]).toMatchObject({
      assigned: 5000,
      activity: -13000,
      available: -6000,
    });
    expect(nov.categories[ids.Tanken]).toMatchObject({
      assigned: 0,
      activity: -4000,
      available: -4000,
    });
    expect(nov.categories[ids.Miete]).toMatchObject({
      assigned: 90000,
      activity: 0,
      available: 90000,
    });
    expect(nov.income).toBe(250000);
    expect(nov.readyToAssign).toBe(450000 - 105000);
    expect(nov.overspent).toBe(-10000);
    expect(nov.uncategorized).toEqual({ count: 1, sum: -1500 });

    // Overspending carries over negative, not deducted from RTA.
    const dec = await month("2026-12");
    expect(dec.categories[ids.Essen]).toMatchObject({ assigned: 0, activity: 0, available: -6000 });
    expect(dec.readyToAssign).toBe(450000 - 105000);
  });

  it("lets assigning to a future month reduce Ready to Assign right away", async () => {
    const { month, assign, tx, giro, ids } = await setup();
    await tx(giro, "2026-11-01", 100000, ids.income);
    expect((await month("2026-11")).readyToAssign).toBe(100000);
    await assign("2027-02", ids.Miete, 30000);
    expect((await month("2026-11")).readyToAssign).toBe(70000);
    const feb = await month("2027-02");
    expect(feb.categories[ids.Miete]).toMatchObject({
      assigned: 30000,
      activity: 0,
      available: 30000,
    });
    // Future-dated income only counts from its month on.
    await tx(giro, "2027-05-01", 50000, ids.income);
    expect((await month("2026-11")).readyToAssign).toBe(70000);
    expect((await month("2027-05")).readyToAssign).toBe(120000);
  });

  it("does not count other workspaces' data", async () => {
    const { month, createBudget, owner, tx, giro, ids } = await setup();
    const other = await createBudget("Other");
    await tx(giro, "2026-11-01", 100000, ids.income);
    const res = await owner.get(`/workspaces/${other.id}/months/2026-11`);
    expect(await json<Summary>(res)).toMatchObject({ income: 0, readyToAssign: 0 });
    expect((await month("2026-11")).income).toBe(100000);
  });

  it("validates the month and is readable by viewers only through membership", async () => {
    const { owner, budget, join, client } = await setup();
    for (const bad of ["2026-13", "2026-1", "nov", "2026-11-01"]) {
      expect((await owner.get(`/workspaces/${budget.id}/months/${bad}`)).status, bad).toBe(404);
    }
    const viewer = await join("viewer", "viewer@example.com");
    expect((await viewer.get(`/workspaces/${budget.id}/months/2026-11`)).status).toBe(200);
    expect((await client().get(`/workspaces/${budget.id}/months/2026-11`)).status).toBe(401);
  });
});

describe("assigning", () => {
  it("sets (not adds) the amount and returns the new summary", async () => {
    const { assign, ids } = await setup();
    let res = await assign("2026-11", ids.Miete, 50000);
    expect(res.status).toBe(200);
    expect((await json<Summary>(res)).categories[ids.Miete]?.assigned).toBe(50000);
    res = await assign("2026-11", ids.Miete, 20000);
    const summary = await json<Summary>(res);
    expect(summary.categories[ids.Miete]?.assigned).toBe(20000);
    expect(summary.readyToAssign).toBe(-20000);
    res = await assign("2026-11", ids.Miete, 0);
    expect((await json<Summary>(res)).readyToAssign).toBe(0);
  });

  it("rejects non-integers, the income category and ids of other workspaces", async () => {
    const { assign, ids, createBudget, seed, owner } = await setup();
    expect((await assign("2026-11", ids.Miete, 10.5)).status).toBe(400);
    expect((await assign("2026-11", ids.Miete, 1e20)).status).toBe(400);
    expect((await assign("2026-11", ids.Miete, "5" as unknown as number)).status).toBe(400);
    expect((await assign("2026-11", ids.income, 100)).status).toBe(404);
    expect((await assign("2026-13", ids.Miete, 100)).status).toBe(404);
    expect((await assign("2026-11", "nope", 100)).status).toBe(404);
    const other = await createBudget("Other");
    const theirs = await seed(other.id, { G: ["X"] });
    expect((await assign("2026-11", theirs.X, 100)).status).toBe(404);
    const theirMonth = await owner.get(`/workspaces/${other.id}/months/2026-11`);
    expect((await json<Summary>(theirMonth)).assigned).toBe(0);
  });

  it("needs editor rights", async () => {
    const { join, base, ids } = await setup();
    const viewer = await join("viewer", "viewer@example.com");
    const res = await viewer.request("PUT", `${base}/2026-11/categories/${ids.Miete}`, {
      assigned: 1,
    });
    expect(res.status).toBe(403);
    expect(
      (await viewer.post(`${base}/2026-11/move`, { from: ids.Miete, to: ids.Essen, amount: 1 }))
        .status,
    ).toBe(403);
    const editor = await join("editor", "editor@example.com");
    expect(
      (await editor.request("PUT", `${base}/2026-11/categories/${ids.Miete}`, { assigned: 1 }))
        .status,
    ).toBe(200);
  });
});

describe("moving money", () => {
  it("moves between categories without touching Ready to Assign", async () => {
    const { assign, base, owner, ids } = await setup();
    await assign("2026-11", ids.Miete, 10000);
    const res = await owner.post(`${base}/2026-11/move`, {
      from: ids.Miete,
      to: ids.Essen,
      amount: 2500,
    });
    expect(res.status).toBe(200);
    const m = await json<Summary>(res);
    expect(m.categories[ids.Miete]?.assigned).toBe(7500);
    expect(m.categories[ids.Essen]?.assigned).toBe(2500);
    expect(m.readyToAssign).toBe(-10000);
  });

  it("moves from and to Ready to Assign", async () => {
    const { assign, base, owner, ids } = await setup();
    let m = await json<Summary>(
      await owner.post(`${base}/2026-11/move`, {
        from: "ready_to_assign",
        to: ids.Essen,
        amount: 4000,
      }),
    );
    expect(m.categories[ids.Essen]?.assigned).toBe(4000);
    expect(m.readyToAssign).toBe(-4000);
    await assign("2026-11", ids.Essen, 4000);
    m = await json<Summary>(
      await owner.post(`${base}/2026-11/move`, {
        from: ids.Essen,
        to: "ready_to_assign",
        amount: 1500,
      }),
    );
    expect(m.categories[ids.Essen]?.assigned).toBe(2500);
    expect(m.readyToAssign).toBe(-2500);
  });

  it("rejects bad requests and changes nothing", async () => {
    const { assign, base, owner, ids, createBudget, seed } = await setup();
    await assign("2026-11", ids.Miete, 10000);
    const other = await createBudget("Other");
    const theirs = await seed(other.id, { G: ["X"] });
    const attempt = async (body: unknown) =>
      (await owner.post(`${base}/2026-11/move`, body)).status;
    expect(await attempt({ from: ids.Miete, to: ids.Miete, amount: 1 })).toBe(400);
    expect(await attempt({ from: "ready_to_assign", to: "ready_to_assign", amount: 1 })).toBe(400);
    expect(await attempt({ from: ids.Miete, to: ids.Essen, amount: 0 })).toBe(400);
    expect(await attempt({ from: ids.Miete, to: ids.Essen, amount: -5 })).toBe(400);
    expect(await attempt({ from: ids.Miete, to: ids.Essen, amount: 1.5 })).toBe(400);
    expect(await attempt({ from: ids.Miete, to: ids.income, amount: 1 })).toBe(400);
    expect(await attempt({ from: ids.income, to: ids.Miete, amount: 1 })).toBe(400);
    // Cross-budget target: must not leave the debit half applied.
    expect(await attempt({ from: ids.Miete, to: theirs.X, amount: 100 })).toBe(400);
    expect(await attempt({ from: theirs.X, to: ids.Miete, amount: 100 })).toBe(400);
    const m = await json<Summary>(await owner.get(`${base}/2026-11`));
    expect(m.categories[ids.Miete]?.assigned).toBe(10000);
    const theirMonth = await json<Summary>(
      await owner.get(`/workspaces/${other.id}/months/2026-11`),
    );
    expect(theirMonth.assigned).toBe(0);
  });
});

describe("quick budgeting by history", () => {
  type Setup = Awaited<ReturnType<typeof setup>>;
  interface Averages {
    months: { last3: number; all: number };
    categories: Record<
      string,
      { last3: { assigned: number; spent: number }; all: { assigned: number; spent: number } }
    >;
  }
  const averages = async (s: Setup, key = "2026-11"): Promise<Averages> =>
    json<Averages>(await s.owner.get(`${s.base}/${key}/averages`));
  const average = (s: Setup, body: Record<string, unknown>, key = "2026-11") =>
    s.owner.post(`${s.base}/${key}/assign-average`, body);
  const budgetPath = (s: Setup) => `/workspaces/${s.budget.id}`;

  /** Spending and assignments from July to October; Essen is the interesting one. */
  async function withHistory() {
    const s = await setup();
    const { tx, giro, ids, assign } = s;
    await tx(giro, "2026-07-03", -9000, ids.Essen);
    await tx(giro, "2026-08-03", -6000, ids.Essen);
    await tx(giro, "2026-09-03", -3000, ids.Essen);
    await tx(giro, "2026-10-03", -2000, ids.Essen);
    await tx(giro, "2026-10-04", 500, ids.Essen); // refund nets out
    await tx(giro, "2026-10-05", -100, ids.Tanken);
    await tx(giro, "2026-11-02", -7777, ids.Essen); // the month itself does not count
    await assign("2026-08", ids.Essen, 10000);
    await assign("2026-09", ids.Essen, 20000);
    await assign("2026-10", ids.Essen, 20000);
    await assign("2026-11", ids.Miete, 50000);
    return s;
  }

  it("lists the averages per category, over the months before the shown one", async () => {
    const s = await withHistory();
    const a = await averages(s);
    // History starts with the first transaction in July: 4 months, the last 3 are Aug-Oct.
    expect(a.months).toEqual({ last3: 3, all: 4 });
    expect(a.categories[s.ids.Essen]).toEqual({
      // assigned 50000 ÷ 3 up; spent (6000 + 3000 + 1500) ÷ 3
      last3: { assigned: 16667, spent: 3500 },
      all: { assigned: 12500, spent: 4875 }, // 50000 ÷ 4; (9000 + 10500) ÷ 4
    });
    expect(a.categories[s.ids.Tanken]?.last3).toEqual({ assigned: 0, spent: 34 });
    expect(a.categories[s.ids.Miete]?.all).toEqual({ assigned: 0, spent: 0 });
    expect(a.categories[s.ids.income]).toBeUndefined();
    // Further back there is less history, none at the first month.
    expect((await averages(s, "2026-08")).months).toEqual({ last3: 1, all: 1 });
    expect((await averages(s, "2026-07")).months).toEqual({ last3: 0, all: 0 });
    expect((await averages(s, "2025-01")).months).toEqual({ last3: 0, all: 0 });
  });

  it("starts the history at the first assignment when it is older than any transaction", async () => {
    const s = await setup();
    await s.assign("2026-09", s.ids.Miete, 30000);
    const a = await averages(s);
    expect(a.months).toEqual({ last3: 2, all: 2 });
    expect(a.categories[s.ids.Miete]?.last3.assigned).toBe(15000);
  });

  it("sets the chosen average on the given categories in one go", async () => {
    const s = await withHistory();
    const res = await average(s, {
      source: "spent",
      period: "last3",
      categoryIds: [s.ids.Essen, s.ids.Tanken],
    });
    expect(res.status).toBe(200);
    const m = await json<Summary>(res);
    expect(m.categories[s.ids.Essen]?.assigned).toBe(3500);
    expect(m.categories[s.ids.Tanken]?.assigned).toBe(34);
    expect(m.categories[s.ids.Miete]?.assigned).toBe(50000); // not listed: untouched
    expect(m.readyToAssign).toBe(-(3500 + 34 + 50000 + 50000));
    // Setting, not adding: repeating gives the same result.
    const again = await json<Summary>(
      await average(s, { source: "spent", period: "last3", categoryIds: [s.ids.Essen] }),
    );
    expect(again.categories[s.ids.Essen]?.assigned).toBe(3500);
  });

  it("without ids sets every visible regular category: hidden ones stay, the income category too", async () => {
    const s = await withHistory();
    await s.owner.patch(`${budgetPath(s)}/categories/${s.ids.Tanken}`, { hidden: true });
    await s.assign("2026-11", s.ids.Tanken, 222);
    const m = await json<Summary>(await average(s, { source: "assigned", period: "all" }));
    expect(m.categories[s.ids.Essen]?.assigned).toBe(12500);
    expect(m.categories[s.ids.Miete]?.assigned).toBe(0); // no history: reset to the average 0
    expect(m.categories[s.ids.Tanken]?.assigned).toBe(222);
    expect(s.ids.income in m.categories).toBe(false);
    // A hidden group is skipped as a whole.
    await s.assign("2026-11", s.ids.Essen, 111);
    await s.owner.patch(`${budgetPath(s)}/category-groups/${s.ids.Alltag}`, { hidden: true });
    const skipped = await json<Summary>(await average(s, { source: "assigned", period: "all" }));
    expect(skipped.categories[s.ids.Essen]?.assigned).toBe(111);
  });

  it("answers 409 without history and 400 for foreign or income categories, changing nothing", async () => {
    const s = await withHistory();
    expect((await average(s, { source: "spent", period: "all" }, "2026-07")).status).toBe(409);
    const other = await s.createBudget("Other");
    const theirs = await s.seed(other.id, { G: ["X"] });
    for (const categoryIds of [[s.ids.income], [s.ids.Essen, theirs.X]]) {
      const res = await average(s, { source: "spent", period: "last3", categoryIds });
      expect(res.status).toBe(400);
    }
    expect((await average(s, { source: "nope", period: "last3" })).status).toBe(400);
    expect((await average(s, { source: "spent", period: "last3" }, "2026-13")).status).toBe(404);
    expect((await s.month("2026-11")).categories[s.ids.Essen]?.assigned).toBe(0);
  });

  it("needs editor rights for writing, viewers may read the averages", async () => {
    const s = await withHistory();
    const viewer = await s.join("viewer", "viewer@example.com");
    expect((await viewer.get(`${s.base}/2026-11/averages`)).status).toBe(200);
    const res = await viewer.post(`${s.base}/2026-11/assign-average`, {
      source: "spent",
      period: "last3",
    });
    expect(res.status).toBe(403);
  });

  it("reads activity through the credit card payment mapping", async () => {
    const s = await setup();
    const created = await json<{ id: string }>(
      await s.owner.post(`${budgetPath(s)}/accounts`, { name: "Visa", type: "credit_card" }),
    );
    const enabled = await s.owner.patch(`${budgetPath(s)}/accounts/${created.id}`, {
      paymentCategory: true,
    });
    const paymentId = (await json<{ paymentCategoryId: string }>(enabled)).paymentCategoryId;
    await s.tx(created.id, "2026-10-05", -5000, s.ids.Essen);
    const a = await averages(s);
    expect(a.categories[s.ids.Essen]?.last3.spent).toBe(5000); // the history starts in October
    // The card's category receives the spending (+5000 activity): nothing was spent from it.
    expect(a.categories[paymentId]?.last3.spent).toBe(0);
  });
});
