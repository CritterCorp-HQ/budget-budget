import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { categories, categoryGroups, payees } from "../db/schema.ts";
import { createTestDatabase } from "../test/harness.ts";
import { createWorld, json, type World } from "../test/world.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

interface Rule {
  id: string;
  field: string;
  operator: string;
  value: string;
  amount: number | null;
  setPayeeId: string | null;
  setPayeeName: string | null;
  setCategoryId: string | null;
  setCategoryName: string | null;
}

async function categoriesOf(workspaceId: string) {
  const [group] = await database.db
    .insert(categoryGroups)
    .values({ workspaceId, name: "Alltag" })
    .returning({ id: categoryGroups.id });
  const [food] = await database.db
    .insert(categories)
    .values({ workspaceId, groupId: group?.id, name: "Essen" })
    .returning({ id: categories.id });
  const [income] = await database.db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.workspaceId, workspaceId), eq(categories.kind, "income")));
  return { food: food?.id as string, income: income?.id as string };
}

const base = (w: World) => `/workspaces/${w.home}/rules`;
const list = async (w: World) => (await json<{ rules: Rule[] }>(await w.owner.get(base(w)))).rules;
async function create(w: World, body: Record<string, unknown>) {
  const res = await w.owner.post(base(w), body);
  expect(res.status).toBe(201);
  return json<Rule>(res);
}
const rewe = { field: "payee", operator: "contains", value: "  rewe " };

describe("rules", () => {
  it("creates rules at the end, resolving payee names and category names", async () => {
    const w = await createWorld(database);
    const c = await categoriesOf(w.home);
    const first = await create(w, { ...rewe, setPayeeName: "REWE", setCategoryId: c.food });
    const second = await create(w, {
      field: "memo",
      operator: "starts_with",
      value: "Gehalt",
      amount: 250000,
      setCategoryId: c.income,
    });
    expect(first).toMatchObject({
      value: "rewe",
      amount: null,
      setPayeeName: "REWE",
      setCategoryName: "Essen",
    });
    expect(second).toMatchObject({ amount: 250000, setPayeeId: null, setCategoryId: c.income });
    expect((await list(w)).map((r) => r.id)).toEqual([first.id, second.id]);
    // The payee is found again (ignoring case), not duplicated.
    const third = await create(w, { ...rewe, value: "edeka", setPayeeName: "rewe" });
    expect(third.setPayeeId).toBe(first.setPayeeId);
    expect(await database.db.select().from(payees)).toHaveLength(1);
  });

  it("validates input and references", async () => {
    const w = await createWorld(database);
    const mine = await categoriesOf(w.home);
    const theirs = await categoriesOf(w.other);
    const [foreignPayee] = await database.db
      .insert(payees)
      .values({ workspaceId: w.other, name: "Fremd" })
      .returning({ id: payees.id });
    const post = async (body: Record<string, unknown>) => w.owner.post(base(w), body);
    const action = { setCategoryId: mine.food };

    expect((await post({ ...rewe })).status).toBe(400);
    expect(await json(await post({ ...rewe }))).toEqual({ error: "no_action" });
    expect((await post({ ...rewe, setCategoryId: null })).status).toBe(400);
    expect((await post({ ...rewe, value: "   ", ...action })).status).toBe(400);
    expect((await post({ ...rewe, value: "x".repeat(201), ...action })).status).toBe(400);
    expect((await post({ ...rewe, field: "iban", ...action })).status).toBe(400);
    expect((await post({ ...rewe, amount: 1.5, ...action })).status).toBe(400);
    const both = await post({
      ...rewe,
      setPayeeName: "A",
      setPayeeId: foreignPayee?.id,
      ...action,
    });
    expect(both.status).toBe(400);
    const foreignCategory = await post({ ...rewe, setCategoryId: theirs.food });
    expect(foreignCategory.status).toBe(400);
    expect(await json(foreignCategory)).toEqual({ error: "invalid_reference" });
    const foreign = await post({ ...rewe, setPayeeId: foreignPayee?.id });
    expect(await json(foreign)).toEqual({ error: "invalid_reference" });
    expect(await list(w)).toEqual([]);
  });

  it("updates rules, clears actions but keeps at least one", async () => {
    const w = await createWorld(database);
    const c = await categoriesOf(w.home);
    const rule = await create(w, { ...rewe, setPayeeName: "REWE", setCategoryId: c.food });
    const url = `${base(w)}/${rule.id}`;

    const changed = await json<Rule>(
      await w.editor.patch(url, { operator: "equals", amount: -500, setPayeeName: "Rewe Markt" }),
    );
    expect(changed).toMatchObject({
      operator: "equals",
      amount: -500,
      setPayeeName: "Rewe Markt",
      setCategoryName: "Essen",
    });
    const noAmount = await json<Rule>(await w.editor.patch(url, { amount: null }));
    expect(noAmount.amount).toBeNull();
    expect((await w.editor.patch(url, { setPayeeId: null })).status).toBe(200);
    const last = await w.editor.patch(url, { setCategoryId: null });
    expect(last.status).toBe(400);
    expect(await json(last)).toEqual({ error: "no_action" });
    expect((await w.editor.patch(url, { setCategoryId: c.income })).status).toBe(200);
    expect((await w.owner.patch(`${base(w)}/${crypto.randomUUID()}`, { value: "x" })).status).toBe(
      404,
    );
  });

  it("deletes rules", async () => {
    const w = await createWorld(database);
    const c = await categoriesOf(w.home);
    const rule = await create(w, { ...rewe, setCategoryId: c.food });
    expect((await w.editor.delete(`${base(w)}/${rule.id}`)).status).toBe(204);
    expect((await w.editor.delete(`${base(w)}/${rule.id}`)).status).toBe(404);
    expect(await list(w)).toEqual([]);
  });

  it("reorders, also a subset", async () => {
    const w = await createWorld(database);
    const c = await categoriesOf(w.home);
    const [a, b, d] = [
      await create(w, { ...rewe, value: "a", setCategoryId: c.food }),
      await create(w, { ...rewe, value: "b", setCategoryId: c.food }),
      await create(w, { ...rewe, value: "d", setCategoryId: c.food }),
    ] as [Rule, Rule, Rule];
    const url = `${base(w)}/reorder`;
    expect((await w.owner.post(url, { ids: [d.id, b.id, a.id] })).status).toBe(200);
    expect((await list(w)).map((r) => r.id)).toEqual([d.id, b.id, a.id]);
    // Subset: d and a swap places, b stays.
    await w.owner.post(url, { ids: [a.id, d.id] });
    expect((await list(w)).map((r) => r.id)).toEqual([a.id, b.id, d.id]);
    expect((await w.owner.post(url, { ids: [a.id, a.id] })).status).toBe(400);
    expect((await w.owner.post(url, { ids: [a.id, crypto.randomUUID()] })).status).toBe(400);
    const foreign = await w.owner.post(`/workspaces/${w.other}/rules/reorder`, { ids: [a.id] });
    expect(foreign.status).toBe(400);
  });

  it("lets viewers read and try rules but not change them", async () => {
    const w = await createWorld(database);
    const c = await categoriesOf(w.home);
    const rule = await create(w, { ...rewe, setPayeeName: "REWE", setCategoryId: c.food });
    expect((await w.viewer.get(base(w))).status).toBe(200);
    expect((await w.viewer.post(`${base(w)}/test`, { payee: "REWE SAGT DANKE" })).status).toBe(200);
    expect((await w.viewer.post(base(w), { ...rewe, setCategoryId: c.food })).status).toBe(403);
    expect((await w.viewer.patch(`${base(w)}/${rule.id}`, { value: "x" })).status).toBe(403);
    expect((await w.viewer.delete(`${base(w)}/${rule.id}`)).status).toBe(403);
    expect((await w.viewer.post(`${base(w)}/reorder`, { ids: [rule.id] })).status).toBe(403);
  });

  it("keeps workspaces apart", async () => {
    const w = await createWorld(database);
    const c = await categoriesOf(w.home);
    const rule = await create(w, { ...rewe, setCategoryId: c.food });
    expect((await w.outsider.get(base(w))).status).toBe(404);
    // The rule's id under another budget the caller belongs to is simply not there.
    const res = await w.outsider.patch(`/workspaces/${w.other}/rules/${rule.id}`, { value: "x" });
    expect([403, 404]).toContain(res.status);
    expect(await list(w)).toHaveLength(1);
    expect(
      (await json<{ rules: Rule[] }>(await w.outsider.get(`/workspaces/${w.other}/rules`))).rules,
    ).toEqual([]);
  });
});

describe("trying rules", () => {
  it("reports the outcome and the rules that applied", async () => {
    const w = await createWorld(database);
    const c = await categoriesOf(w.home);
    const rename = await create(w, { ...rewe, setPayeeName: "REWE" });
    const categorize = await create(w, {
      field: "memo",
      operator: "contains",
      value: "markt",
      setCategoryId: c.food,
    });
    const test = async (body: Record<string, unknown>) =>
      json<Record<string, unknown>>(await w.viewer.post(`${base(w)}/test`, body));

    expect(await test({ payee: "REWE SAGT  DANKE", memo: "Wochenmarkt", amount: -1250 })).toEqual({
      payeeId: rename.setPayeeId,
      payeeName: "REWE",
      transferAccountId: null,
      transferAccountName: null,
      categoryId: c.food,
      categoryName: "Essen",
      categoryIcon: null,
      appliedRuleIds: [rename.id, categorize.id],
    });
    expect(await test({ payee: "Edeka" })).toEqual({
      payeeId: null,
      payeeName: null,
      transferAccountId: null,
      transferAccountName: null,
      categoryId: null,
      categoryName: null,
      categoryIcon: null,
      appliedRuleIds: [],
    });
    expect(
      ((await test({ memo: "Markt" })) as { appliedRuleIds: string[] }).appliedRuleIds,
    ).toEqual([categorize.id]);
  });

  it("respects the amount condition", async () => {
    const w = await createWorld(database);
    const c = await categoriesOf(w.home);
    await create(w, { ...rewe, amount: -999, setCategoryId: c.food });
    const test = async (amount: number) =>
      json<{ categoryId: string | null }>(
        await w.owner.post(`${base(w)}/test`, { payee: "rewe", amount }),
      );
    expect((await test(-999)).categoryId).toBe(c.food);
    expect((await test(-1000)).categoryId).toBeNull();
  });
});
