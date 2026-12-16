import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { categories, categoryGroups, transactionSplits, transactions } from "../db/schema.ts";
import { createTestDatabase } from "../test/harness.ts";
import { createWorld, json, type World } from "../test/world.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

interface Line {
  id: string;
  amount: number;
  categoryId: string | null;
  memo: string;
  payeeId: string | null;
  payeeName: string | null;
}
interface Tx {
  id: string;
  amount: number;
  categoryId: string | null;
  payeeId: string | null;
  approved: boolean;
  splits: Line[];
}

async function setup(w: World, workspaceId = w.home) {
  const mk = async (name: string, type: string) =>
    (
      await json<{ id: string }>(
        await w.owner.post(`/workspaces/${workspaceId}/accounts`, { name, type }),
      )
    ).id;
  const [group] = await database.db
    .insert(categoryGroups)
    .values({ workspaceId, name: "Alltag" })
    .returning({ id: categoryGroups.id });
  const [food, home] = await database.db
    .insert(categories)
    .values([
      { workspaceId, groupId: group?.id, name: "Essen" },
      { workspaceId, groupId: group?.id, name: "Haushalt" },
    ])
    .returning({ id: categories.id });
  const [income] = await database.db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.workspaceId, workspaceId), eq(categories.kind, "income")));
  return {
    checking: await mk("Giro", "checking"),
    savings: await mk("Spar", "savings"),
    loan: await mk("Kredit", "loan"),
    food: food?.id as string,
    home: home?.id as string,
    income: income?.id as string,
    base: `/workspaces/${workspaceId}`,
  };
}
type S = Awaited<ReturnType<typeof setup>>;

const post = (w: World, s: S, body: Record<string, unknown>) =>
  w.owner.post(`${s.base}/transactions`, { date: "2026-03-05", amount: -5000, ...body });
const receipt = (s: S) => [
  { amount: -3000, categoryId: s.food, memo: "Obst" },
  { amount: -2000, categoryId: s.home },
];
const list = async (w: World, s: S, query = "") =>
  (await json<{ transactions: Tx[] }>(await w.owner.get(`${s.base}/transactions${query}`)))
    .transactions;
const month = async (w: World, s: S, key = "2026-03") =>
  json<{
    categories: Record<string, { activity: number }>;
    income: number;
    uncategorized: { count: number; sum: number };
  }>(await w.owner.get(`${s.base}/months/${key}`));
const reviewCount = async (w: World, s: S) =>
  (await json<{ count: number }>(await w.owner.get(`${s.base}/transactions/review-count`))).count;
const created = async (w: World, s: S) =>
  json<Tx>(await post(w, s, { accountId: s.checking, splits: receipt(s) }));

describe("creating a split", () => {
  it("stores the lines in order and lists them with the transaction", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const res = await post(w, s, {
      accountId: s.checking,
      payeeName: "REWE",
      splits: [
        { amount: -3000, categoryId: s.food, memo: " Obst " },
        { amount: -2000, categoryId: s.home, payeeName: "dm" },
      ],
    });
    expect(res.status).toBe(201);
    const tx = await json<Tx>(res);
    expect(tx).toMatchObject({ amount: -5000, categoryId: null });
    expect(tx.splits).toMatchObject([
      { amount: -3000, categoryId: s.food, memo: "Obst", payeeId: null },
      { amount: -2000, categoryId: s.home, memo: "", payeeName: "dm" },
    ]);
    expect((await list(w, s))[0]?.splits).toHaveLength(2);
  });

  it("returns an empty array for normal transactions", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const normal = await json<Tx>(await post(w, s, { accountId: s.checking, categoryId: s.food }));
    expect(normal.splits).toEqual([]);
  });

  it("does not touch the payee's remembered category", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    await post(w, s, { accountId: s.checking, payeeName: "REWE", splits: receipt(s) });
    const { payees } = await json<{ payees: { lastCategoryId: string | null }[] }>(
      await w.owner.get(`${s.base}/payees`),
    );
    expect(payees[0]?.lastCategoryId).toBeNull();
  });

  it("refuses lines that do not add up, or fewer than two", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    for (const splits of [
      [{ amount: -3000, categoryId: s.food }, { amount: -1999 }],
      [{ amount: -5000, categoryId: s.food }],
    ]) {
      const res = await post(w, s, { accountId: s.checking, splits });
      expect(res.status).toBe(400);
      expect(await json(res)).toEqual({ error: "splits_mismatch" });
    }
    expect(await list(w, s)).toEqual([]);
  });

  it("refuses a category on the parent, tracking accounts and transfers", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    for (const body of [
      { accountId: s.checking, categoryId: s.food },
      { accountId: s.loan },
      { accountId: s.checking, transferAccountId: s.savings },
    ]) {
      const res = await post(w, s, { ...body, splits: receipt(s) });
      expect(res.status).toBe(400);
      expect(await json(res)).toEqual({ error: "split_not_allowed" });
    }
  });

  it("looks up line categories and payees within the budget", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const foreign = await setup(w, w.other);
    const category = await post(w, s, {
      accountId: s.checking,
      splits: [{ amount: -3000, categoryId: foreign.food }, { amount: -2000 }],
    });
    expect(category.status).toBe(400);
    expect(await json(category)).toEqual({ error: "invalid_reference", field: "categoryId" });
    const other = await json<Tx>(
      await w.owner.post(`${foreign.base}/transactions`, {
        accountId: foreign.checking,
        date: "2026-03-01",
        amount: -1,
        payeeName: "Fremd",
      }),
    );
    const payee = await post(w, s, {
      accountId: s.checking,
      splits: [
        { amount: -3000, payeeId: other.payeeId },
        { amount: -2000, categoryId: s.food },
      ],
    });
    expect(payee.status).toBe(400);
    expect(await json(payee)).toEqual({ error: "invalid_reference", field: "payeeId" });
  });
});

describe("editing a split", () => {
  it("replaces the lines", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const tx = await created(w, s);
    const res = await w.owner.patch(`${s.base}/transactions/${tx.id}`, {
      splits: [
        { amount: -1000, categoryId: s.food },
        { amount: -1000, categoryId: s.home },
        { amount: -3000, categoryId: s.food },
      ],
    });
    expect(res.status).toBe(200);
    expect((await json<Tx>(res)).splits.map((l) => l.amount)).toEqual([-1000, -1000, -3000]);
    expect(await database.db.select().from(transactionSplits)).toHaveLength(3);
  });

  it("keeps the lines on edits that leave the amount alone", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const tx = await created(w, s);
    const res = await w.owner.patch(`${s.base}/transactions/${tx.id}`, {
      memo: "Wocheneinkauf",
      cleared: true,
    });
    expect((await json<Tx>(res)).splits).toHaveLength(2);
  });

  it("refuses a new amount without matching lines", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const tx = await created(w, s);
    const bad = await w.owner.patch(`${s.base}/transactions/${tx.id}`, { amount: -6000 });
    expect(bad.status).toBe(400);
    expect(await json(bad)).toEqual({ error: "splits_mismatch" });
    const stale = await w.owner.patch(`${s.base}/transactions/${tx.id}`, {
      amount: -6000,
      splits: receipt(s),
    });
    expect(stale.status).toBe(400);
    const ok = await w.owner.patch(`${s.base}/transactions/${tx.id}`, {
      amount: -6000,
      splits: [
        { amount: -4000, categoryId: s.food },
        { amount: -2000, categoryId: s.home },
      ],
    });
    expect(ok.status).toBe(200);
    expect(await json<Tx>(ok)).toMatchObject({ amount: -6000 });
  });

  it("un-splits with null or [] and takes the category from the request", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const first = await created(w, s);
    const a = await w.owner.patch(`${s.base}/transactions/${first.id}`, { splits: null });
    expect(await json<Tx>(a)).toMatchObject({ splits: [], categoryId: null });
    const second = await created(w, s);
    const b = await w.owner.patch(`${s.base}/transactions/${second.id}`, {
      splits: [],
      categoryId: s.food,
    });
    expect(await json<Tx>(b)).toMatchObject({ splits: [], categoryId: s.food });
    expect(await database.db.select().from(transactionSplits)).toEqual([]);
  });

  it("splits an existing categorized transaction", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const tx = await json<Tx>(await post(w, s, { accountId: s.checking, categoryId: s.food }));
    const res = await w.owner.patch(`${s.base}/transactions/${tx.id}`, { splits: receipt(s) });
    expect(await json<Tx>(res)).toMatchObject({ categoryId: null });
    expect((await month(w, s)).categories[s.food]?.activity).toBe(-3000);
  });

  it("refuses a category, a transfer or a tracking account for a split", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const tx = await created(w, s);
    for (const body of [
      { categoryId: s.food },
      { transferAccountId: s.savings },
      { accountId: s.loan },
    ]) {
      const res = await w.owner.patch(`${s.base}/transactions/${tx.id}`, body);
      expect(res.status).toBe(400);
      expect(await json(res)).toEqual({ error: "split_not_allowed" });
    }
  });

  it("refuses to split a transfer half", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const half = await json<Tx>(
      await post(w, s, { accountId: s.checking, transferAccountId: s.savings }),
    );
    const res = await w.owner.patch(`${s.base}/transactions/${half.id}`, { splits: receipt(s) });
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({ error: "split_not_allowed" });
  });

  it("is not picked as the counterpart of a new transfer", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const tx = await created(w, s);
    const res = await post(w, s, {
      accountId: s.savings,
      amount: 5000,
      transferAccountId: s.checking,
    });
    expect(res.status).toBe(201);
    const [row] = await database.db.select().from(transactions).where(eq(transactions.id, tx.id));
    expect(row?.transferTransactionId).toBeNull();
  });

  it("removes the lines together with the transaction", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const tx = await created(w, s);
    expect((await w.owner.delete(`${s.base}/transactions/${tx.id}`)).status).toBe(204);
    expect(await database.db.select().from(transactionSplits)).toEqual([]);
  });

  it("is a 404 for a transaction of another budget", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const foreign = await setup(w, w.other);
    const tx = await created(w, foreign);
    const res = await w.owner.patch(`${s.base}/transactions/${tx.id}`, { splits: null });
    expect(res.status).toBe(404);
  });
});

describe("budget math", () => {
  it("counts each line as activity of its category", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    await post(w, s, { accountId: s.checking, splits: receipt(s) });
    await post(w, s, { accountId: s.checking, amount: -700, categoryId: s.food });
    const m = await month(w, s);
    expect(m.categories[s.food]?.activity).toBe(-3700);
    expect(m.categories[s.home]?.activity).toBe(-2000);
    expect(m.uncategorized).toEqual({ count: 0, sum: 0 });
  });

  it("treats a line in the income category as income", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    await post(w, s, {
      accountId: s.checking,
      amount: 10000,
      splits: [
        { amount: 12000, categoryId: s.income },
        { amount: -2000, categoryId: s.food },
      ],
    });
    const m = await month(w, s);
    expect(m.income).toBe(12000);
    expect(m.categories[s.food]?.activity).toBe(-2000);
  });

  it("counts a split with uncategorized lines once, with the sum of those lines", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    await post(w, s, {
      accountId: s.checking,
      splits: [{ amount: -3000, categoryId: s.food }, { amount: -1500 }, { amount: -500 }],
    });
    await post(w, s, { accountId: s.checking, amount: -100 });
    const m = await month(w, s);
    expect(m.uncategorized).toEqual({ count: 2, sum: -2100 });
    expect(m.categories[s.food]?.activity).toBe(-3000);
  });

  it("books the lines in the month of the transaction", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    await post(w, s, { accountId: s.checking, date: "2026-02-10", splits: receipt(s) });
    expect((await month(w, s, "2026-03")).categories[s.food]?.activity).toBe(0);
    expect((await month(w, s, "2026-02")).categories[s.food]?.activity).toBe(-3000);
  });
});

describe("review", () => {
  it("needs review while unapproved or while a line has no category", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const complete = await created(w, s);
    expect(await reviewCount(w, s)).toBe(0);
    await database.db
      .update(transactions)
      .set({ approved: false })
      .where(eq(transactions.id, complete.id));
    expect(await reviewCount(w, s)).toBe(1);
    await w.owner.post(`${s.base}/transactions/approve`, { ids: [complete.id] });
    expect(await reviewCount(w, s)).toBe(0);

    await post(w, s, {
      accountId: s.checking,
      splits: [{ amount: -3000, categoryId: s.food }, { amount: -2000 }],
    });
    expect(await reviewCount(w, s)).toBe(1);
    expect(await list(w, s, "?review=true")).toHaveLength(1);
  });
});

describe("search", () => {
  it("finds a split by the memo of a line", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    await post(w, s, { accountId: s.checking, splits: receipt(s) });
    await post(w, s, { accountId: s.checking, amount: -100, memo: "Brot" });
    const hit = await list(w, s, "?q=obst");
    expect(hit).toHaveLength(1);
    expect(hit[0]?.splits).toHaveLength(2);
  });
});
