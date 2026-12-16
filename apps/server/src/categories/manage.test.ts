import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { accounts, categoryMonths, transactions } from "../db/schema.ts";
import { budgetWorld, type CategoryList, json } from "../test/budget-world.ts";
import { createTestDatabase } from "../test/harness.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

const names = (list: CategoryList) =>
  list.groups.map((g) => [g.name, g.categories.map((c) => c.name)] as const);

describe("managing groups and categories", () => {
  it("creates, renames, hides and orders groups and categories", async () => {
    const { owner, budget } = await budgetWorld(database);
    const base = `/workspaces/${budget.id}`;
    let res = await owner.post(`${base}/category-groups`, { name: "  Fixkosten " });
    expect(res.status).toBe(201);
    await owner.post(`${base}/category-groups`, { name: "Alltag" });
    let list = await json<CategoryList>(await owner.get(`${base}/categories`));
    expect(names(list)).toEqual([
      ["Fixkosten", []],
      ["Alltag", []],
    ]);
    const [fixed, daily] = list.groups;
    if (!fixed || !daily) throw new Error("setup");

    await owner.post(`${base}/categories`, { groupId: fixed.id, name: "Miete" });
    await owner.post(`${base}/categories`, { groupId: fixed.id, name: "Strom" });
    res = await owner.post(`${base}/categories`, { groupId: daily.id, name: "Essen" });
    list = await json<CategoryList>(res);
    expect(names(list)).toEqual([
      ["Fixkosten", ["Miete", "Strom"]],
      ["Alltag", ["Essen"]],
    ]);
    const [miete, strom] = list.groups[0]?.categories ?? [];
    if (!miete || !strom) throw new Error("setup");

    // Rename + hide
    res = await owner.patch(`${base}/categories/${miete.id}`, { name: "Kaltmiete", hidden: true });
    list = await json<CategoryList>(res);
    expect(list.groups[0]?.categories[0]).toMatchObject({ name: "Kaltmiete", hidden: true });
    res = await owner.patch(`${base}/category-groups/${daily.id}`, { name: "Leben", hidden: true });
    expect((await json<CategoryList>(res)).groups[1]).toMatchObject({
      name: "Leben",
      hidden: true,
    });

    // Reorder categories within a group
    res = await owner.request("PUT", `${base}/category-groups/${fixed.id}/categories/order`, {
      ids: [strom.id, miete.id],
    });
    expect(names(await json<CategoryList>(res))[0]).toEqual(["Fixkosten", ["Strom", "Kaltmiete"]]);
    // ...needs exactly the group's categories
    res = await owner.request("PUT", `${base}/category-groups/${fixed.id}/categories/order`, {
      ids: [strom.id],
    });
    expect(res.status).toBe(409);

    // Reorder groups
    res = await owner.request("PUT", `${base}/category-groups/order`, {
      ids: [daily.id, fixed.id],
    });
    expect(names(await json<CategoryList>(res)).map(([n]) => n)).toEqual(["Leben", "Fixkosten"]);
    res = await owner.request("PUT", `${base}/category-groups/order`, { ids: [daily.id] });
    expect(res.status).toBe(409);

    // Move a category to another group (appended)
    res = await owner.patch(`${base}/categories/${strom.id}`, { groupId: daily.id });
    expect(names(await json<CategoryList>(res))).toEqual([
      ["Leben", ["Essen", "Strom"]],
      ["Fixkosten", ["Kaltmiete"]],
    ]);
  });

  it("moves a category to a position, within its group or into another", async () => {
    const { owner, budget } = await budgetWorld(database);
    const base = `/workspaces/${budget.id}`;
    await owner.post(`${base}/category-groups`, { name: "G1" });
    await owner.post(`${base}/category-groups`, { name: "G2" });
    let list = await json<CategoryList>(await owner.get(`${base}/categories`));
    const [g1, g2] = list.groups;
    if (!g1 || !g2) throw new Error("setup");
    for (const n of ["a", "b", "c"]) {
      await owner.post(`${base}/categories`, { groupId: g1.id, name: n });
    }
    for (const n of ["x", "y"]) {
      await owner.post(`${base}/categories`, { groupId: g2.id, name: n });
    }
    list = await json<CategoryList>(await owner.get(`${base}/categories`));
    const [a, , c] = list.groups[0]?.categories ?? [];
    if (!a || !c) throw new Error("setup");

    // Within the group
    let res = await owner.patch(`${base}/categories/${c.id}`, { groupId: g1.id, position: 0 });
    expect(names(await json<CategoryList>(res))[0]).toEqual(["G1", ["c", "a", "b"]]);
    // Into another group, in the middle; both groups stay consistent
    res = await owner.patch(`${base}/categories/${a.id}`, { groupId: g2.id, position: 1 });
    expect(names(await json<CategoryList>(res))).toEqual([
      ["G1", ["c", "b"]],
      ["G2", ["x", "a", "y"]],
    ]);
    // A position past the end appends
    res = await owner.patch(`${base}/categories/${a.id}`, { groupId: g1.id, position: 99 });
    expect(names(await json<CategoryList>(res))).toEqual([
      ["G1", ["c", "b", "a"]],
      ["G2", ["x", "y"]],
    ]);
    // `position` needs `groupId`; foreign group is rejected and nothing changes
    expect((await owner.patch(`${base}/categories/${a.id}`, { position: 0 })).status).toBe(400);
    res = await owner.patch(`${base}/categories/${a.id}`, {
      groupId: "00000000-0000-4000-8000-000000000000",
      position: 0,
    });
    expect(res.status).toBe(400);
  });

  it("deletes empty groups only", async () => {
    const { owner, budget, seed } = await budgetWorld(database);
    const ids = await seed(budget.id, { Voll: ["A"], Leer: [] });
    const base = `/workspaces/${budget.id}/category-groups`;
    const full = await owner.delete(`${base}/${ids.Voll}`);
    expect(full.status).toBe(409);
    expect(await full.json()).toEqual({ error: "group_not_empty" });
    const res = await owner.delete(`${base}/${ids.Leer}`);
    expect(res.status).toBe(200);
    expect(names(await json<CategoryList>(res))).toEqual([["Voll", ["A"]]]);
  });

  it("offers a starter set once, in the requested language", async () => {
    const { owner, budget } = await budgetWorld(database);
    const url = `/workspaces/${budget.id}/categories/starter`;
    const res = await owner.post(url, { language: "en" });
    expect(res.status).toBe(201);
    const list = await json<CategoryList>(res);
    expect(list.groups[0]?.name).toBe("Fixed costs");
    expect(list.groups.every((g) => g.categories.length > 0)).toBe(true);
    expect((await owner.post(url, { language: "de" })).status).toBe(409);
  });

  it("protects the income category", async () => {
    const { owner, budget, seed } = await budgetWorld(database);
    const ids = await seed(budget.id, { G: ["A"] });
    const base = `/workspaces/${budget.id}`;
    const income = ids.income;
    expect((await owner.patch(`${base}/categories/${income}`, { name: "x" })).status).toBe(404);
    expect((await owner.patch(`${base}/categories/${income}`, { hidden: true })).status).toBe(404);
    expect((await owner.patch(`${base}/categories/${ids.A}`, { groupId: income })).status).toBe(
      400,
    );
    expect((await owner.delete(`${base}/categories/${income}`)).status).toBe(404);
    expect((await owner.delete(`${base}/categories/${ids.A}?replacementId=${income}`)).status).toBe(
      400,
    );
    const list = await json<CategoryList>(await owner.get(`${base}/categories`));
    expect(list.income.id).toBe(income);
  });

  it("rejects invalid input", async () => {
    const { owner, budget } = await budgetWorld(database);
    const base = `/workspaces/${budget.id}`;
    expect((await owner.post(`${base}/category-groups`, { name: "  " })).status).toBe(400);
    expect((await owner.post(`${base}/category-groups`, {})).status).toBe(400);
    expect((await owner.patch(`${base}/category-groups/not-a-uuid`, { name: "x" })).status).toBe(
      404,
    );
    expect((await owner.delete(`${base}/categories/not-a-uuid`)).status).toBe(404);
  });
});

describe("category icons", () => {
  it("sets, changes and clears an emoji, rejecting anything else", async () => {
    const { owner, budget, seed } = await budgetWorld(database);
    const ids = await seed(budget.id, { G: ["Miete"] });
    const url = `/workspaces/${budget.id}/categories/${ids.Miete}`;
    const icon = async () =>
      (await json<CategoryList>(await owner.get(`/workspaces/${budget.id}/categories`))).groups[0]
        ?.categories[0]?.icon;

    expect(await icon()).toBeNull();
    let res = await owner.patch(url, { icon: "🏠" });
    expect(res.status).toBe(200);
    expect((await json<CategoryList>(res)).groups[0]?.categories[0]?.icon).toBe("🏠");
    expect((await owner.patch(url, { icon: "👨‍👩‍👧" })).status).toBe(200);
    expect(await icon()).toBe("👨‍👩‍👧");

    for (const bad of ["", "a", "🏠🚗", "🏠 Miete", "x".repeat(50)]) {
      expect((await owner.patch(url, { icon: bad })).status, bad).toBe(400);
    }
    expect(await icon()).toBe("👨‍👩‍👧");

    res = await owner.patch(url, { icon: null });
    expect(res.status).toBe(200);
    expect(await icon()).toBeNull();
  });

  it("moves leading emoji of names to icons for the whole budget, in one go", async () => {
    const { owner, budget, seed } = await budgetWorld(database);
    const ids = await seed(budget.id, {
      Fix: ["🏠 Miete", "Strom", "🚗Auto", "👨‍👩‍👧   Kinder", "🛒 Essen", "🎁"],
      Spaß: ["🎬 Kino"],
    });
    const base = `/workspaces/${budget.id}`;
    // Already has an icon: stays as is.
    await owner.patch(`${base}/categories/${ids["🛒 Essen"]}`, { icon: "🍎" });

    const res = await owner.post(`${base}/categories/icons-from-names`, {});
    expect(res.status).toBe(200);
    const list = await json<CategoryList>(res);
    const pairs = list.groups.flatMap((g) => g.categories).map((c) => [c.icon, c.name]);
    expect(pairs).toHaveLength(7);
    expect(pairs).toEqual(
      expect.arrayContaining([
        ["🏠", "Miete"],
        [null, "Strom"],
        ["🚗", "Auto"],
        ["👨‍👩‍👧", "Kinder"],
        ["🍎", "🛒 Essen"],
        [null, "🎁"],
        ["🎬", "Kino"],
      ]),
    );

    // Repeating changes nothing.
    const again = await json<CategoryList>(
      await owner.post(`${base}/categories/icons-from-names`, {}),
    );
    expect(again).toEqual(list);
  });
});

describe("roles", () => {
  it("lets viewers read but not write, editors write", async () => {
    const { owner, budget, join, seed } = await budgetWorld(database);
    const ids = await seed(budget.id, { G: ["A", "B"] });
    const viewer = await join("viewer", "viewer@example.com");
    const editor = await join("editor", "editor@example.com");
    const base = `/workspaces/${budget.id}`;

    expect((await viewer.get(`${base}/categories`)).status).toBe(200);
    const writes: [string, string, unknown?][] = [
      ["POST", `${base}/category-groups`, { name: "X" }],
      ["PATCH", `${base}/category-groups/${ids.G}`, { name: "X" }],
      ["DELETE", `${base}/category-groups/${ids.G}`],
      ["PUT", `${base}/category-groups/order`, { ids: [ids.G] }],
      ["PUT", `${base}/category-groups/${ids.G}/categories/order`, { ids: [ids.A, ids.B] }],
      ["POST", `${base}/categories`, { groupId: ids.G, name: "X" }],
      ["PATCH", `${base}/categories/${ids.A}`, { name: "X" }],
      ["DELETE", `${base}/categories/${ids.A}`],
      ["POST", `${base}/categories/starter`, {}],
      ["POST", `${base}/categories/icons-from-names`, {}],
    ];
    for (const [method, path, body] of writes) {
      expect((await viewer.request(method, path, body ?? {})).status, `${method} ${path}`).toBe(
        403,
      );
    }
    expect((await editor.post(`${base}/categories`, { groupId: ids.G, name: "C" })).status).toBe(
      201,
    );
    expect((await owner.get(`${base}/categories`)).status).toBe(200);
  });
});

describe("ids of other workspaces", () => {
  it("are never accepted", async () => {
    const { owner, budget, createBudget, seed } = await budgetWorld(database);
    const other = await createBudget("Other");
    const mine = await seed(budget.id, { G: ["A", "B"] });
    const theirs = await seed(other.id, { Fremd: ["X", "Y"] });
    const base = `/workspaces/${budget.id}`;

    // Path ids
    expect(
      (await owner.patch(`${base}/category-groups/${theirs.Fremd}`, { name: "h" })).status,
    ).toBe(404);
    expect((await owner.delete(`${base}/category-groups/${theirs.Fremd}`)).status).toBe(404);
    expect((await owner.patch(`${base}/categories/${theirs.X}`, { name: "h" })).status).toBe(404);
    expect((await owner.delete(`${base}/categories/${theirs.X}`)).status).toBe(404);
    expect(
      (
        await owner.request("PUT", `${base}/category-groups/${theirs.Fremd}/categories/order`, {
          ids: [theirs.X, theirs.Y],
        })
      ).status,
    ).toBe(404);
    // Body ids
    expect(
      (await owner.post(`${base}/categories`, { groupId: theirs.Fremd, name: "h" })).status,
    ).toBe(400);
    expect(
      (await owner.patch(`${base}/categories/${mine.A}`, { groupId: theirs.Fremd })).status,
    ).toBe(400);
    expect(
      (
        await owner.request("PUT", `${base}/category-groups/${mine.G}/categories/order`, {
          ids: [mine.A, theirs.X],
        })
      ).status,
    ).toBe(409);
    expect(
      (await owner.request("PUT", `${base}/category-groups/order`, { ids: [theirs.Fremd] })).status,
    ).toBe(409);
    // Replacement of another budget
    expect(
      (await owner.delete(`${base}/categories/${mine.A}?replacementId=${theirs.X}`)).status,
    ).toBe(400);

    // Nothing of the other budget changed
    const list = await json<CategoryList>(await owner.get(`/workspaces/${other.id}/categories`));
    expect(names(list)).toEqual([["Fremd", ["X", "Y"]]]);
    const mineList = await json<CategoryList>(await owner.get(`${base}/categories`));
    expect(names(mineList)).toEqual([["G", ["A", "B"]]]);
  });
});

describe("deleting a category", () => {
  async function setup() {
    const world = await budgetWorld(database);
    const ids = await world.seed(world.budget.id, { G: ["Old", "New", "Unused"] });
    const [account] = await database.db
      .insert(accounts)
      .values({ workspaceId: world.budget.id, name: "Giro", type: "checking", currency: "EUR" })
      .returning({ id: accounts.id });
    if (!account) throw new Error("setup");
    return { ...world, ids, accountId: account.id };
  }

  it("deletes an unused category right away", async () => {
    const { owner, budget, ids } = await setup();
    const res = await owner.delete(`/workspaces/${budget.id}/categories/${ids.Unused}`);
    expect(res.status).toBe(200);
    expect(names(await json<CategoryList>(res))).toEqual([["G", ["Old", "New"]]]);
  });

  it("requires a replacement when transactions or assigned money exist", async () => {
    const { owner, budget, ids, accountId } = await setup();
    await database.db
      .insert(transactions)
      .values({ accountId, date: "2026-11-02", amount: -500, categoryId: ids.Old });
    const url = `/workspaces/${budget.id}/categories/${ids.Old}`;
    const res = await owner.delete(url);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "replacement_required" });

    await database.db.delete(transactions);
    await database.db
      .insert(categoryMonths)
      .values({ categoryId: ids.Old, month: "2026-11-01", assigned: 100 });
    expect((await owner.delete(url)).status).toBe(409);
    // a zero assignment is not money
    await database.db.update(categoryMonths).set({ assigned: 0 });
    expect((await owner.delete(url)).status).toBe(200);
  });

  it("moves transactions and merges assignments into the replacement", async () => {
    const { owner, budget, ids, accountId } = await setup();
    await database.db.insert(transactions).values([
      { accountId, date: "2026-11-02", amount: -500, categoryId: ids.Old },
      { accountId, date: "2026-11-03", amount: -200, categoryId: ids.New },
    ]);
    await database.db.insert(categoryMonths).values([
      { categoryId: ids.Old, month: "2026-10-01", assigned: 1000 },
      { categoryId: ids.Old, month: "2026-11-01", assigned: 300 },
      { categoryId: ids.New, month: "2026-11-01", assigned: 700 },
    ]);

    const res = await owner.delete(
      `/workspaces/${budget.id}/categories/${ids.Old}?replacementId=${ids.New}`,
    );
    expect(res.status).toBe(200);
    expect(names(await json<CategoryList>(res))).toEqual([["G", ["New", "Unused"]]]);

    const months = await database.db.select().from(categoryMonths).orderBy(categoryMonths.month);
    expect(months.map((m) => [m.categoryId, m.month, m.assigned])).toEqual([
      [ids.New, "2026-10-01", 1000],
      [ids.New, "2026-11-01", 1000],
    ]);
    const moved = await database.db
      .select({ categoryId: transactions.categoryId })
      .from(transactions)
      .where(eq(transactions.categoryId, ids.New));
    expect(moved).toHaveLength(2);
  });

  it("rejects itself as replacement and leaves everything untouched", async () => {
    const { owner, budget, ids, accountId } = await setup();
    await database.db
      .insert(transactions)
      .values({ accountId, date: "2026-11-02", amount: -500, categoryId: ids.Old });
    const res = await owner.delete(
      `/workspaces/${budget.id}/categories/${ids.Old}?replacementId=${ids.Old}`,
    );
    expect(res.status).toBe(400);
    expect(await database.db.select().from(transactions)).toHaveLength(1);
  });
});
