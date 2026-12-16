import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { budgetWorld, type CategoryList, json } from "../test/budget-world.ts";
import { createTestDatabase } from "../test/harness.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

interface Summary {
  categories: Record<string, { assigned: number; activity: number; available: number }>;
  available: number;
  readyToAssign: number;
}
interface Account {
  id: string;
  paymentCategoryId: string | null;
}

async function setup() {
  const world = await budgetWorld(database);
  const b = `/workspaces/${world.budget.id}`;
  const ids = await world.seed(world.budget.id, { Alltag: ["Essen", "Tanken"] });
  const account = async (name: string, type: string, extra: Record<string, unknown> = {}) =>
    json<Account>(await world.owner.post(`${b}/accounts`, { name, type, ...extra }));
  const giro = await account("Giro", "checking", {
    startingBalance: { amount: 100000, date: "2026-11-01" },
  });
  const card = await account("Visa", "credit_card");
  const enable = async (id = card.id) =>
    world.owner.patch(`${b}/accounts/${id}`, { paymentCategory: true });
  const tx = async (body: Record<string, unknown>) => {
    const res = await world.owner.post(`${b}/transactions`, {
      date: "2026-11-05",
      accountId: card.id,
      ...body,
    });
    expect(res.status).toBe(201);
    return json<{ id: string }>(res);
  };
  const month = async () => json<Summary>(await world.owner.get(`${b}/months/2026-11`));
  const categories = async () => json<CategoryList>(await world.owner.get(`${b}/categories`));
  return { ...world, b, ids, giro, card, enable, tx, month, categories, account };
}

describe("payment category of a credit card", () => {
  it("is created on enabling, in its own group named after the account, and found again", async () => {
    const s = await setup();
    const res = await s.enable();
    expect(res.status).toBe(200);
    const account = await json<Account>(res);
    expect(account.paymentCategoryId).not.toBeNull();
    const list = await s.categories();
    const group = list.groups.find((g) => g.name === "Kreditkartenzahlungen");
    expect(group?.categories).toMatchObject([
      { id: account.paymentCategoryId, name: "Visa", paymentAccountId: s.card.id },
    ]);
    // Idempotent; a second card lands in the same group.
    await s.enable();
    const amex = await s.account("Amex", "credit_card");
    await s.enable(amex.id);
    const again = (await s.categories()).groups.find((g) => g.name === "Kreditkartenzahlungen");
    expect(again?.categories.map((c) => c.name)).toEqual(["Visa", "Amex"]);
  });

  it("is rejected for accounts that are not on-budget credit cards", async () => {
    const s = await setup();
    expect((await s.enable(s.giro.id)).status).toBe(400);
    const tracking = await s.account("Karte extern", "credit_card", { onBudget: false });
    expect((await s.enable(tracking.id)).status).toBe(400);
    // Switching the type to checking in the same request doesn't help.
    const res = await s.owner.patch(`${s.b}/accounts/${s.card.id}`, {
      type: "checking",
      paymentCategory: true,
    });
    expect(res.status).toBe(400);
  });

  it("blocks changing the type while enabled, and deleting the category directly", async () => {
    const s = await setup();
    const { paymentCategoryId } = await json<Account>(await s.enable());
    expect((await s.owner.patch(`${s.b}/accounts/${s.card.id}`, { type: "cash" })).status).toBe(
      409,
    );
    const del = await s.owner.delete(`${s.b}/categories/${paymentCategoryId}`);
    expect(del.status).toBe(409);
  });

  it("renames the category with the account while the names match", async () => {
    const s = await setup();
    await s.enable();
    await s.owner.patch(`${s.b}/accounts/${s.card.id}`, { name: "Visa Gold" });
    expect((await s.categories()).groups.flatMap((g) => g.categories).map((c) => c.name)).toContain(
      "Visa Gold",
    );
  });

  it("moves spending from the category into the payment category, RTA unchanged", async () => {
    const s = await setup();
    await s.owner.request("PUT", `${s.b}/months/2026-11/categories/${s.ids.Essen}`, {
      assigned: 40000,
    });
    const before = await s.month();
    await s.tx({ amount: -5000, categoryId: s.ids.Essen });
    const plain = await s.month();
    expect(plain.categories[s.ids.Essen]).toMatchObject({ activity: -5000, available: 35000 });
    const { paymentCategoryId: p } = await json<Account>(await s.enable());
    const after = await s.month();
    expect(after.categories[s.ids.Essen]).toEqual(plain.categories[s.ids.Essen]);
    expect(after.categories[p as string]).toMatchObject({ activity: 5000, available: 5000 });
    expect(after.readyToAssign).toBe(before.readyToAssign);
    expect(after.available).toBe(plain.available + 5000);
  });

  it("applies to refunds, income-categorized lines and uncategorized transactions", async () => {
    const s = await setup();
    const { paymentCategoryId: p } = await json<Account>(await s.enable());
    await s.tx({ amount: -8000, categoryId: s.ids.Essen });
    await s.tx({ amount: 3000, categoryId: s.ids.Essen });
    await s.tx({ amount: 2000, categoryId: s.ids.income });
    await s.tx({ amount: -700 });
    const m = await s.month();
    expect(m.categories[p as string]?.activity).toBe(5000);
    expect(m.categories[s.ids.Essen]?.activity).toBe(-5000);
  });

  it("handles split lines on the card", async () => {
    const s = await setup();
    const { paymentCategoryId: p } = await json<Account>(await s.enable());
    await s.tx({
      amount: -5000,
      splits: [
        { amount: -3000, categoryId: s.ids.Essen },
        { amount: -2000, categoryId: s.ids.Tanken },
      ],
    });
    const m = await s.month();
    expect(m.categories[s.ids.Essen]?.activity).toBe(-3000);
    expect(m.categories[s.ids.Tanken]?.activity).toBe(-2000);
    expect(m.categories[p as string]?.activity).toBe(5000);
  });

  it("reduces the payment category by a payment from an on-budget account", async () => {
    const s = await setup();
    const { paymentCategoryId: p } = await json<Account>(await s.enable());
    await s.tx({ amount: -5000, categoryId: s.ids.Essen });
    const before = await s.month();
    await s.tx({ amount: 3000, transferAccountId: s.giro.id });
    const m = await s.month();
    expect(m.categories[p as string]).toMatchObject({ activity: 2000, available: 2000 });
    expect(m.readyToAssign).toBe(before.readyToAssign);
    // The other half (in the checking account) doesn't touch any category.
    expect(m.available).toBe(before.available - 3000);
  });

  it("makes the payment category equal to minus the card balance when all is categorized", async () => {
    const s = await setup();
    const { paymentCategoryId: p } = await json<Account>(await s.enable());
    await s.tx({ amount: -5000, categoryId: s.ids.Essen });
    await s.tx({ amount: -1200, categoryId: s.ids.Tanken });
    await s.tx({ amount: 3000, transferAccountId: s.giro.id });
    // Order doesn't matter: entered earlier in time than the spending.
    await s.tx({ date: "2026-10-01", amount: -400, categoryId: s.ids.Essen });
    const accounts = await json<{ accounts: (Account & { balance: number })[] }>(
      await s.owner.get(`${s.b}/accounts`),
    );
    const balance = accounts.accounts.find((a) => a.id === s.card.id)?.balance as number;
    expect(balance).toBe(-3600);
    expect((await s.month()).categories[p as string]?.available).toBe(-balance);
  });

  it("does not change anything for a card without a payment category", async () => {
    const s = await setup();
    await s.tx({ amount: -5000, categoryId: s.ids.Essen });
    const m = await s.month();
    expect(Object.keys(m.categories)).toHaveLength(2);
    expect(m.categories[s.ids.Essen]?.activity).toBe(-5000);
  });

  it("turns off again: unused category disappears with its empty group", async () => {
    const s = await setup();
    await s.enable();
    const res = await s.owner.patch(`${s.b}/accounts/${s.card.id}`, { paymentCategory: false });
    expect((await json<Account>(res)).paymentCategoryId).toBeNull();
    expect((await s.categories()).groups.map((g) => g.name)).toEqual(["Alltag"]);
  });

  it("keeps a used category as a regular one when turned off", async () => {
    const s = await setup();
    const { paymentCategoryId: p } = await json<Account>(await s.enable());
    await s.owner.request("PUT", `${s.b}/months/2026-11/categories/${p}`, { assigned: 1000 });
    await s.tx({ amount: -5000, categoryId: s.ids.Essen });
    await s.owner.patch(`${s.b}/accounts/${s.card.id}`, { paymentCategory: false });
    const m = await s.month();
    expect(m.categories[p as string]).toMatchObject({ assigned: 1000, activity: 0 });
    const kept = (await s.categories()).groups.flatMap((g) => g.categories).find((c) => c.id === p);
    expect(kept).toMatchObject({ paymentAccountId: null });
    // Now it is a regular category and can be deleted with a replacement.
    expect(
      (await s.owner.delete(`${s.b}/categories/${p}?replacementId=${s.ids.Essen}`)).status,
    ).toBe(200);
  });

  it("is removed together with an account that is deleted", async () => {
    const s = await setup();
    await s.enable();
    expect((await s.owner.delete(`${s.b}/accounts/${s.card.id}`)).status).toBe(204);
    expect(
      (await s.categories()).groups.flatMap((g) => g.categories).some((c) => c.name === "Visa"),
    ).toBe(false);
  });

  it("answers 404 for foreign or unknown accounts, and lets viewers only read", async () => {
    const s = await setup();
    const other = await s.createBudget("Other");
    const foreign = await json<Account>(
      await s.owner.post(`/workspaces/${other.id}/accounts`, { name: "X", type: "credit_card" }),
    );
    const res = await s.owner.patch(`${s.b}/accounts/${foreign.id}`, { paymentCategory: true });
    expect(res.status).toBe(404);
    const viewer = await s.join("viewer", "viewer@example.com");
    const denied = await viewer.patch(`${s.b}/accounts/${s.card.id}`, { paymentCategory: true });
    expect(denied.status).toBe(403);
    await s.enable();
    expect((await viewer.get(`${s.b}/categories`)).status).toBe(200);
  });
});
