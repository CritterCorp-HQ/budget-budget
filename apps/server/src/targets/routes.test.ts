import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { accounts, categoryTargets, transactions } from "../db/schema.ts";
import { budgetWorld, json } from "../test/budget-world.ts";
import { createTestDatabase } from "../test/harness.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

interface Target {
  type: string;
  amount: number;
  needed: number;
  progress: number | null;
  funded: boolean;
  [key: string]: unknown;
}
interface Summary {
  categories: Record<
    string,
    { assigned: number; activity: number; available: number; target: Target | null }
  >;
  neededTotal: number;
  readyToAssign: number;
}

async function setup() {
  const world = await budgetWorld(database);
  const ids = await world.seed(world.budget.id, {
    Fix: ["Miete", "Versicherung"],
    Alltag: ["Essen", "Sparen", "Urlaub"],
  });
  const [giro] = await database.db
    .insert(accounts)
    .values({ workspaceId: world.budget.id, name: "Giro", type: "checking", currency: "EUR" })
    .returning({ id: accounts.id });
  if (!giro) throw new Error("setup");
  const budgetPath = `/workspaces/${world.budget.id}`;
  const months = `${budgetPath}/months`;
  const targetPath = (categoryId: string) => `${budgetPath}/categories/${categoryId}/target`;
  const setTarget = (categoryId: string, target: unknown) =>
    world.owner.request("PUT", targetPath(categoryId), target);
  const month = async (key: string) => json<Summary>(await world.owner.get(`${months}/${key}`));
  const assign = (key: string, categoryId: string, assigned: number) =>
    world.owner.request("PUT", `${months}/${key}/categories/${categoryId}`, { assigned });
  const assignNeeded = (key: string, body: unknown = {}) =>
    world.owner.post(`${months}/${key}/assign-needed`, body);
  const spend = (date: string, amount: number, categoryId: string) =>
    database.db.insert(transactions).values({ accountId: giro.id, date, amount, categoryId });
  return {
    ...world,
    ids,
    budgetPath,
    months,
    targetPath,
    setTarget,
    month,
    assign,
    assignNeeded,
    spend,
  };
}

describe("target CRUD", () => {
  it("stores and replaces one target per category, each type", async () => {
    const { setTarget, ids, month } = await setup();
    expect((await setTarget(ids.Essen, { type: "balance", amount: 10000 })).status).toBe(200);
    expect((await month("2026-11")).categories[ids.Essen]?.target).toMatchObject({
      type: "balance",
      amount: 10000,
    });

    const byDate = await setTarget(ids.Essen, {
      type: "balance_by_date",
      amount: 60000,
      month: "2027-02",
    });
    expect(await json(byDate)).toEqual({
      type: "balance_by_date",
      amount: 60000,
      month: "2027-02",
    });
    expect((await month("2026-11")).categories[ids.Essen]?.target).toMatchObject({
      type: "balance_by_date",
      month: "2027-02",
    });
    expect(await database.db.select().from(categoryTargets)).toHaveLength(1);

    await setTarget(ids.Miete, {
      type: "set_aside",
      amount: 1000,
      unit: "weeks",
      count: 1,
      due: "2026-11-06",
    });
    await setTarget(ids.Versicherung, {
      type: "refill",
      amount: 5000,
      count: 3,
      due: "2026-11-01",
    });
    const nov = await month("2026-11");
    expect(nov.categories[ids.Miete]?.target).toMatchObject({
      type: "set_aside",
      unit: "weeks",
      count: 1,
      due: "2026-11-06",
    });
    expect(nov.categories[ids.Versicherung]?.target).toMatchObject({
      type: "refill",
      count: 3,
      due: "2026-11-01",
    });
    expect(nov.categories[ids.Sparen]?.target).toBeNull();
  });

  it("validates per type", async () => {
    const { setTarget, ids } = await setup();
    const bad = [
      {},
      { type: "nope", amount: 100 },
      { type: "balance", amount: 0 },
      { type: "balance", amount: -5 },
      { type: "balance", amount: 10.5 },
      { type: "balance", amount: "100" },
      { type: "balance_by_date", amount: 100 },
      { type: "balance_by_date", amount: 100, month: "2027-13" },
      { type: "balance_by_date", amount: 100, month: "2027-02-01" },
      { type: "set_aside", amount: 100, unit: "weeks", count: 1 },
      { type: "set_aside", amount: 100, unit: "days", count: 1, due: "2026-11-06" },
      { type: "set_aside", amount: 100, unit: "weeks", count: 0, due: "2026-11-06" },
      { type: "set_aside", amount: 100, unit: "weeks", count: 1, due: "2026-02-30" },
      { type: "set_aside", amount: 100, unit: "weeks", count: 1, due: "06.11.2026" },
      { type: "refill", amount: 100, count: 1 },
      { type: "refill", amount: 100, count: 0, due: "2026-11-01" },
    ];
    for (const body of bad) {
      expect((await setTarget(ids.Essen, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(await database.db.select().from(categoryTargets)).toHaveLength(0);
  });

  it("deletes a target (404 when there is none) and cascades with the category", async () => {
    const { setTarget, ids, owner, targetPath, month, budgetPath } = await setup();
    await setTarget(ids.Essen, { type: "balance", amount: 10000 });
    expect((await owner.delete(targetPath(ids.Essen))).status).toBe(204);
    expect((await month("2026-11")).categories[ids.Essen]?.target).toBeNull();
    expect((await owner.delete(targetPath(ids.Essen))).status).toBe(404);

    await setTarget(ids.Sparen, { type: "balance", amount: 10000 });
    expect((await owner.delete(`${budgetPath}/categories/${ids.Sparen}`)).status).toBe(200);
    expect(await database.db.select().from(categoryTargets)).toHaveLength(0);
  });

  it("refuses the income category, unknown ids and categories of other workspaces", async () => {
    const { setTarget, ids, createBudget, seed, owner, targetPath } = await setup();
    const body = { type: "balance", amount: 10000 };
    expect((await setTarget(ids.income, body)).status).toBe(404);
    expect((await owner.delete(targetPath(ids.income))).status).toBe(404);
    expect((await setTarget("nope", body)).status).toBe(404);
    const other = await createBudget("Other");
    const theirs = await seed(other.id, { G: ["X"] });
    expect((await setTarget(theirs.X, body)).status).toBe(404);
    expect((await owner.delete(targetPath(theirs.X))).status).toBe(404);
    expect(await database.db.select().from(categoryTargets)).toHaveLength(0);
  });

  it("is writable by editors only", async () => {
    const { join, targetPath, ids, setTarget, months } = await setup();
    await setTarget(ids.Essen, { type: "balance", amount: 10000 });
    const viewer = await join("viewer", "viewer@example.com");
    const body = { type: "balance", amount: 5000 };
    expect((await viewer.request("PUT", targetPath(ids.Essen), body)).status).toBe(403);
    expect((await viewer.delete(targetPath(ids.Essen))).status).toBe(403);
    expect((await viewer.post(`${months}/2026-11/assign-needed`, {})).status).toBe(403);
    // ... but sees the target in the summary.
    const res = await viewer.get(`${months}/2026-11`);
    expect(res.status).toBe(200);
    expect((await json<Summary>(res)).categories[ids.Essen]?.target).toMatchObject({
      amount: 10000,
    });
    const editor = await join("editor", "editor@example.com");
    expect((await editor.request("PUT", targetPath(ids.Essen), body)).status).toBe(200);
  });
});

describe("month summary with targets", () => {
  it("balance: no need, progress by available", async () => {
    const { setTarget, ids, month, assign } = await setup();
    await setTarget(ids.Sparen, { type: "balance", amount: 10000 });
    await assign("2026-11", ids.Sparen, 2500);
    const t = (await month("2026-11")).categories[ids.Sparen]?.target;
    expect(t).toMatchObject({ needed: 0, progress: 0.25, funded: false });
    await assign("2026-11", ids.Sparen, 10000);
    expect((await month("2026-11")).categories[ids.Sparen]?.target).toMatchObject({
      progress: 1,
      funded: true,
    });
  });

  it("balance by date: spreads over the months left, from the start balance", async () => {
    const { setTarget, ids, month, assign, spend } = await setup();
    await setTarget(ids.Urlaub, { type: "balance_by_date", amount: 120000, month: "2027-02" });
    expect((await month("2026-11")).categories[ids.Urlaub]?.target).toMatchObject({
      needed: 30000,
    });
    // 30000 carried into December, less spending in November.
    await assign("2026-11", ids.Urlaub, 40000);
    await spend("2026-11-10", -10000, ids.Urlaub);
    const dec = await month("2026-12");
    // start = 30000, 3 months left: ceil(90000 / 3)
    expect(dec.categories[ids.Urlaub]?.target).toMatchObject({ needed: 30000, progress: 0.25 });
    expect(dec.neededTotal).toBe(30000);
    // Nov: needed was reduced by the assigned 40000 and never negative.
    expect((await month("2026-11")).categories[ids.Urlaub]?.target).toMatchObject({ needed: 0 });
  });

  it("weekly set aside counts due weekdays; neededTotal sums all", async () => {
    const { setTarget, ids, month } = await setup();
    await setTarget(ids.Miete, {
      type: "set_aside",
      amount: 1000,
      unit: "weeks",
      count: 1,
      due: "2026-11-06",
    });
    await setTarget(ids.Essen, {
      type: "refill",
      amount: 5000,
      unit: "months",
      count: 1,
      due: "2026-11-01",
    });
    const nov = await month("2026-11");
    expect(nov.categories[ids.Miete]?.target?.needed).toBe(4000);
    expect(nov.categories[ids.Essen]?.target?.needed).toBe(5000);
    expect(nov.neededTotal).toBe(9000);
    expect((await month("2027-01")).categories[ids.Miete]?.target?.needed).toBe(5000);
  });

  it("yearly set aside counts what was assigned since the last due date", async () => {
    const { setTarget, ids, month, assign } = await setup();
    await setTarget(ids.Versicherung, {
      type: "set_aside",
      amount: 120000,
      unit: "years",
      count: 1,
      due: "2027-03-10",
    });
    // Assigned in the previous period (due 2026-03) doesn't count; Jun and Aug 2026 do.
    await assign("2026-02", ids.Versicherung, 50000);
    await assign("2026-06", ids.Versicherung, 10000);
    await assign("2026-08", ids.Versicherung, 20000);
    await assign("2026-11", ids.Versicherung, 1000);
    const nov = await month("2026-11");
    // 5 months left: ceil((120000 - 30000) / 5) = 18000, minus the 1000 assigned in November.
    expect(nov.categories[ids.Versicherung]?.target).toMatchObject({ needed: 17000 });
    expect(nov.categories[ids.Versicherung]?.target?.progress).toBeCloseTo(31000 / 120000);
    // After the due date the next period starts empty.
    const apr = await month("2027-04");
    expect(apr.categories[ids.Versicherung]?.target?.needed).toBe(10000);
  });

  it("refill: first month of the period, overspending is caught up", async () => {
    const { setTarget, ids, month, assign, spend } = await setup();
    await setTarget(ids.Essen, {
      type: "refill",
      amount: 50000,
      unit: "months",
      count: 1,
      due: "2026-11-01",
    });
    await assign("2026-11", ids.Essen, 50000);
    await spend("2026-11-05", -55000, ids.Essen);
    const dec = await month("2026-12");
    expect(dec.categories[ids.Essen]?.target).toMatchObject({ needed: 55000, progress: 0 });
  });
});

describe("yearly refill", () => {
  it("is stored with its unit and spreads the amount over the twelve months to the due month", async () => {
    const { setTarget, ids, month } = await setup();
    const res = await setTarget(ids.Essen, {
      type: "refill",
      amount: 120000,
      unit: "years",
      count: 1,
      due: "2026-12-01",
    });
    expect(res.status).toBe(200);
    expect((await month("2026-12")).categories[ids.Essen]?.target).toMatchObject({
      type: "refill",
      unit: "years",
      needed: 120000,
    });
    expect((await month("2027-01")).categories[ids.Essen]?.target?.needed).toBe(10000);
    expect((await month("2027-12")).categories[ids.Essen]?.target?.needed).toBe(120000);
  });
});

describe("weekly refill", () => {
  it("is stored with its unit and counts the refill dates of the month", async () => {
    const { setTarget, ids, month } = await setup();
    // Fridays: 4 in November 2026, 5 in January 2027.
    const res = await setTarget(ids.Essen, {
      type: "refill",
      amount: 5000,
      unit: "weeks",
      count: 1,
      due: "2026-11-06",
    });
    expect(res.status).toBe(200);
    expect((await month("2026-11")).categories[ids.Essen]?.target).toMatchObject({
      type: "refill",
      unit: "weeks",
      due: "2026-11-06",
      needed: 20000,
      progress: 0,
    });
    expect((await month("2027-01")).categories[ids.Essen]?.target?.needed).toBe(25000);
  });

  it("defaults to months and rejects other units", async () => {
    const { setTarget, ids, month } = await setup();
    await setTarget(ids.Essen, { type: "refill", amount: 5000, count: 1, due: "2026-11-01" });
    expect((await month("2026-11")).categories[ids.Essen]?.target).toMatchObject({
      unit: "months",
    });
    const bad = await setTarget(ids.Essen, {
      type: "refill",
      amount: 5000,
      unit: "days",
      count: 1,
      due: "2026-11-01",
    });
    expect(bad.status).toBe(400);
  });
});

describe("assign needed", () => {
  async function withTargets() {
    const s = await setup();
    await s.setTarget(s.ids.Essen, {
      type: "refill",
      amount: 5000,
      unit: "months",
      count: 1,
      due: "2026-11-01",
    });
    await s.setTarget(s.ids.Urlaub, { type: "balance_by_date", amount: 30000, month: "2027-02" });
    await s.setTarget(s.ids.Sparen, { type: "balance", amount: 99999 });
    return s;
  }

  it("assigns the needed amount of all categories with a target", async () => {
    const { assignNeeded, ids, month } = await withTargets();
    const res = await assignNeeded("2026-11");
    expect(res.status).toBe(200);
    const body = await json<Summary>(res);
    expect(body.categories[ids.Essen]).toMatchObject({ assigned: 5000, available: 5000 });
    expect(body.categories[ids.Urlaub]).toMatchObject({ assigned: 7500 });
    expect(body.categories[ids.Sparen]).toMatchObject({ assigned: 0 });
    expect(body.categories[ids.Miete]?.assigned).toBe(0);
    expect(body.readyToAssign).toBe(-12500);
    expect(body.neededTotal).toBe(0);
    expect(body.categories[ids.Essen]?.target).toMatchObject({ needed: 0, funded: true });
    expect(await month("2026-11")).toEqual(body);
    // Idempotent: nothing is needed any more.
    expect((await json<Summary>(await assignNeeded("2026-11"))).readyToAssign).toBe(-12500);
  });

  describe("within available", () => {
    // Needs in display order: Essen 5000 (Alltag, pos 0), Urlaub 7500 (pos 2); Miete 4000 (Fix).
    const run = async (readyToAssign: number) => {
      const s = await withTargets();
      await s.setTarget(s.ids.Miete, {
        type: "refill",
        amount: 4000,
        unit: "months",
        count: 1,
        due: "2026-11-01",
      });
      if (readyToAssign > 0) await s.spend("2026-11-01", readyToAssign, s.ids.income);
      const res = await s.assignNeeded("2026-11", { withinAvailable: true });
      expect(res.status).toBe(200);
      return { body: await json<Summary>(res), ids: s.ids };
    };

    it.each([
      ["exactly enough money", 16500],
      ["more than enough money", 20000],
    ])("fulfils all with %s", async (_, income) => {
      const { body, ids } = await run(income);
      expect(body.readyToAssign).toBe(income - 16500);
      expect(body.neededTotal).toBe(0);
      expect(body.categories[ids.Urlaub]?.assigned).toBe(7500);
    });

    it("stops top to bottom, the last funded category gets the rest", async () => {
      const { body, ids } = await run(6000);
      const assigned = Object.values(ids)
        .map((id) => body.categories[id]?.assigned ?? 0)
        .reduce((a, b) => a + b, 0);
      expect(assigned).toBe(6000);
      expect(body.readyToAssign).toBe(0);
      // Fix comes first: Miete is fully funded before Alltag gets anything.
      expect(body.categories[ids.Miete]?.assigned).toBe(4000);
      expect(body.categories[ids.Essen]?.assigned).toBe(2000);
      expect(body.categories[ids.Urlaub]?.assigned).toBe(0);
    });

    it("assigns nothing without available money", async () => {
      const { body, ids } = await run(0);
      expect(body.readyToAssign).toBe(0);
      expect(body.categories[ids.Essen]?.assigned).toBe(0);
      expect(body.categories[ids.Miete]?.assigned).toBe(0);
    });
  });

  it("adds to what is already assigned only up to the need", async () => {
    const { assignNeeded, ids, assign } = await withTargets();
    await assign("2026-11", ids.Essen, 2000);
    const body = await json<Summary>(await assignNeeded("2026-11"));
    expect(body.categories[ids.Essen]?.assigned).toBe(5000);
    await assign("2026-11", ids.Urlaub, 20000);
    const again = await json<Summary>(await assignNeeded("2026-11"));
    expect(again.categories[ids.Urlaub]?.assigned).toBe(20000);
  });

  it("assigns only the given categories", async () => {
    const { assignNeeded, ids } = await withTargets();
    const body = await json<Summary>(await assignNeeded("2026-11", { categoryIds: [ids.Urlaub] }));
    expect(body.categories[ids.Urlaub]?.assigned).toBe(7500);
    expect(body.categories[ids.Essen]?.assigned).toBe(0);
    expect(body.neededTotal).toBe(5000);
    // A category without a target is accepted and ignored.
    const res = await assignNeeded("2026-11", { categoryIds: [ids.Miete] });
    expect(res.status).toBe(200);
    expect((await json<Summary>(res)).categories[ids.Miete]?.assigned).toBe(0);
  });

  it("only affects the requested month", async () => {
    const { assignNeeded, ids, month } = await withTargets();
    await assignNeeded("2026-11");
    expect((await month("2026-10")).categories[ids.Essen]?.assigned).toBe(0);
    const dec = await month("2026-12");
    expect(dec.categories[ids.Essen]?.target?.needed).toBe(0);
    expect(dec.categories[ids.Urlaub]?.target?.needed).toBe(Math.ceil((30000 - 7500) / 3));
  });

  it("rejects foreign ids, bad input and a bad month without changing anything", async () => {
    const { assignNeeded, ids, createBudget, seed, month } = await withTargets();
    const other = await createBudget("Other");
    const theirs = await seed(other.id, { G: ["X"] });
    expect((await assignNeeded("2026-11", { categoryIds: [ids.Essen, theirs.X] })).status).toBe(
      400,
    );
    expect((await assignNeeded("2026-11", { categoryIds: [ids.income] })).status).toBe(400);
    expect((await assignNeeded("2026-11", { categoryIds: ["nope"] })).status).toBe(400);
    expect((await assignNeeded("2026-13")).status).toBe(404);
    expect((await month("2026-11")).categories[ids.Essen]?.assigned).toBe(0);
  });
});
