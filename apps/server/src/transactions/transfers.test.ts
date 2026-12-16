import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { categories, categoryGroups, ignoredImports, transactions } from "../db/schema.ts";
import { createTestDatabase } from "../test/harness.ts";
import { createWorld, json, type World } from "../test/world.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

interface Tx {
  id: string;
  accountId: string;
  accountName: string;
  date: string;
  amount: number;
  payeeId: string | null;
  payeeName: string | null;
  categoryId: string | null;
  memo: string;
  cleared: string;
  isTransfer: boolean;
  transferTransactionId: string | null;
  transferAccountId: string | null;
  transferAccountName: string | null;
  approved: boolean;
}

/** Two on-budget accounts, a loan (tracking account) and two categories. */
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
  const [food, loanCategory] = await database.db
    .insert(categories)
    .values([
      { workspaceId, groupId: group?.id, name: "Essen" },
      { workspaceId, groupId: group?.id, name: "Kredit" },
    ])
    .returning({ id: categories.id });
  return {
    checking: await mk("Giro", "checking"),
    savings: await mk("Tagesgeld", "savings"),
    loan: await mk("Darlehen", "loan"),
    food: food?.id as string,
    loanCategory: loanCategory?.id as string,
    base: `/workspaces/${workspaceId}`,
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;

const post = (w: World, s: Setup, body: Record<string, unknown>) =>
  w.owner.post(`${s.base}/transactions`, { date: "2026-03-10", amount: -5000, ...body });
const add = async (w: World, s: Setup, body: Record<string, unknown>) => {
  const res = await post(w, s, body);
  expect(res.status).toBe(201);
  return json<Tx>(res);
};
const get = async (w: World, s: Setup, id: string) => {
  const list = await json<{ transactions: Tx[] }>(await w.owner.get(`${s.base}/transactions`));
  return list.transactions.find((t) => t.id === id);
};
const rows = (accountId: string) =>
  database.db.select().from(transactions).where(eq(transactions.accountId, accountId));
const reviewCount = async (w: World, s: Setup) =>
  (await json<{ count: number }>(await w.owner.get(`${s.base}/transactions/review-count`))).count;

describe("creating transfers", () => {
  it("creates both halves between two on-budget accounts without categories", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const half = await add(w, s, {
      accountId: s.checking,
      transferAccountId: s.savings,
      memo: "Sparen",
      cleared: true,
    });
    expect(half).toMatchObject({
      accountName: "Giro",
      amount: -5000,
      payeeId: null,
      categoryId: null,
      isTransfer: true,
      transferAccountId: s.savings,
      transferAccountName: "Tagesgeld",
      cleared: "cleared",
      approved: true,
    });
    const [other] = await rows(s.savings);
    expect(other).toMatchObject({
      amount: 5000,
      date: "2026-03-10",
      memo: "Sparen",
      cleared: "uncleared",
      approved: true,
      importId: null,
      transferTransactionId: half.id,
    });
    expect(half.transferTransactionId).toBe(other?.id);
    const seen = await get(w, s, other?.id ?? "");
    expect(seen).toMatchObject({ transferAccountId: s.checking, transferAccountName: "Giro" });
    // Neither half waits for review: no category needed, entered by hand.
    expect(await reviewCount(w, s)).toBe(0);
  });

  it("refuses a category between on-budget accounts and allows it towards a tracking account", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const refused = await post(w, s, {
      accountId: s.checking,
      transferAccountId: s.savings,
      categoryId: s.food,
    });
    expect(refused.status).toBe(400);
    expect(await json(refused)).toEqual({ error: "category_not_allowed" });
    expect(await rows(s.savings)).toEqual([]);

    const paid = await add(w, s, {
      accountId: s.checking,
      transferAccountId: s.loan,
      categoryId: s.loanCategory,
    });
    expect(paid.categoryId).toBe(s.loanCategory);
    const [tracking] = await rows(s.loan);
    expect(tracking).toMatchObject({ amount: 5000, categoryId: null });
    // The tracking side never takes a category.
    const fromLoan = await post(w, s, {
      accountId: s.loan,
      transferAccountId: s.checking,
      categoryId: s.food,
    });
    expect(fromLoan.status).toBe(400);
  });

  it("validates the target account", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const foreign = await setup(w, w.other);
    const same = await post(w, s, { accountId: s.checking, transferAccountId: s.checking });
    expect(same.status).toBe(400);
    expect(await json(same)).toEqual({ error: "same_account" });
    const stranger = await post(w, s, {
      accountId: s.checking,
      transferAccountId: foreign.checking,
    });
    expect(stranger.status).toBe(400);
    expect(await json(stranger)).toEqual({
      error: "invalid_reference",
      field: "transferAccountId",
    });
    expect(
      (await post(w, s, { accountId: s.checking, transferAccountId: crypto.randomUUID() })).status,
    ).toBe(400);
    await w.owner.post(`${s.base}/accounts/${s.savings}/close`, {});
    const closed = await post(w, s, { accountId: s.checking, transferAccountId: s.savings });
    expect(closed.status).toBe(409);
    expect(await json(closed)).toEqual({ error: "account_closed" });
    expect(await rows(s.checking)).toEqual([]);
    // A transfer has no payee.
    expect(
      (await post(w, s, { accountId: s.checking, transferAccountId: s.loan, payeeName: "X" }))
        .status,
    ).toBe(400);
  });

  it("links the only existing counterpart instead of duplicating it", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const [existing] = await database.db
      .insert(transactions)
      .values({
        accountId: s.savings,
        date: "2026-03-14",
        amount: 5000,
        cleared: "cleared",
        approved: false,
        importId: "bank-1",
      })
      .returning();
    const half = await add(w, s, { accountId: s.checking, transferAccountId: s.savings });
    const after = await rows(s.savings);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({
      id: existing?.id,
      date: "2026-03-14",
      importId: "bank-1",
      cleared: "cleared",
      approved: true,
      transferTransactionId: half.id,
    });
    expect(half.transferTransactionId).toBe(existing?.id);
  });

  it("creates a new counterpart when several candidates (or none in range) exist", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    await database.db.insert(transactions).values([
      { accountId: s.savings, date: "2026-03-09", amount: 5000 },
      { accountId: s.savings, date: "2026-03-11", amount: 5000 },
      { accountId: s.savings, date: "2026-01-01", amount: 5000 },
      { accountId: s.savings, date: "2026-03-10", amount: 4999 },
      { accountId: s.savings, date: "2026-03-10", amount: 5000, startingBalance: true },
    ]);
    await add(w, s, { accountId: s.checking, transferAccountId: s.savings });
    expect(await rows(s.savings)).toHaveLength(6);
  });

  it("drops the payee and a forbidden category of a linked counterpart", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const [existing] = await database.db
      .insert(transactions)
      .values({ accountId: s.savings, date: "2026-03-10", amount: 5000, categoryId: s.food })
      .returning();
    await add(w, s, { accountId: s.checking, transferAccountId: s.savings });
    expect((await rows(s.savings))[0]).toMatchObject({ id: existing?.id, categoryId: null });
    // Towards a tracking account the on-budget counterpart keeps its category.
    const [kept] = await database.db
      .insert(transactions)
      .values({ accountId: s.checking, date: "2026-03-10", amount: 7000, categoryId: s.food })
      .returning();
    await add(w, s, { accountId: s.loan, transferAccountId: s.checking, amount: -7000 });
    expect((await rows(s.checking)).find((r) => r.id === kept?.id)).toMatchObject({
      categoryId: s.food,
      transferTransactionId: expect.any(String),
    });
  });
});

describe("editing transfers", () => {
  it("mirrors date and negated amount, but not memo, cleared or approval", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const half = await add(w, s, { accountId: s.checking, transferAccountId: s.savings });
    const patched = await json<Tx>(
      await w.owner.patch(`${s.base}/transactions/${half.id}`, {
        date: "2026-03-12",
        amount: -6000,
        memo: "neu",
        cleared: true,
      }),
    );
    expect(patched).toMatchObject({ date: "2026-03-12", amount: -6000, cleared: "cleared" });
    expect((await rows(s.savings))[0]).toMatchObject({
      date: "2026-03-12",
      amount: 6000,
      cleared: "uncleared",
      memo: null,
    });
    // Editing from the other side mirrors back.
    const other = (await rows(s.savings))[0];
    await w.owner.patch(`${s.base}/transactions/${other?.id}`, { amount: 100 });
    expect((await rows(s.checking))[0]).toMatchObject({ amount: -100 });
  });

  it("refuses payees on a transfer and moving a half onto its counterpart's account", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const half = await add(w, s, { accountId: s.checking, transferAccountId: s.savings });
    const path = `${s.base}/transactions/${half.id}`;
    const payee = await w.owner.patch(path, { payeeName: "Edeka" });
    expect(payee.status).toBe(400);
    expect(await json(payee)).toEqual({ error: "payee_not_allowed" });
    expect((await w.owner.patch(path, { accountId: s.savings })).status).toBe(400);
    expect((await w.owner.patch(path, { categoryId: s.food })).status).toBe(400);
  });

  it("clears categories that the other account no longer allows", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const half = await add(w, s, {
      accountId: s.checking,
      transferAccountId: s.loan,
      categoryId: s.loanCategory,
    });
    const path = `${s.base}/transactions/${half.id}`;
    // Retarget to an on-budget account: the category goes.
    const retargeted = await json<Tx>(await w.owner.patch(path, { transferAccountId: s.savings }));
    expect(retargeted).toMatchObject({ categoryId: null, transferAccountId: s.savings });
    // And back: the category may be set again.
    const again = await json<Tx>(
      await w.owner.patch(path, { transferAccountId: s.loan, categoryId: s.loanCategory }),
    );
    expect(again).toMatchObject({ categoryId: s.loanCategory, transferAccountId: s.loan });
  });

  it("converts a normal transaction into a transfer and back", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const normal = await add(w, s, {
      accountId: s.checking,
      payeeName: "Edeka",
      categoryId: s.food,
    });
    const path = `${s.base}/transactions/${normal.id}`;
    const converted = await json<Tx>(await w.owner.patch(path, { transferAccountId: s.savings }));
    expect(converted).toMatchObject({
      payeeId: null,
      categoryId: null,
      isTransfer: true,
      transferAccountId: s.savings,
    });
    expect(await rows(s.savings)).toHaveLength(1);

    // Back: the counterpart was created by the transfer, so it disappears.
    const back = await json<Tx>(
      await w.owner.patch(path, { transferAccountId: null, payeeName: "Edeka" }),
    );
    expect(back).toMatchObject({ isTransfer: false, transferAccountId: null, payeeName: "Edeka" });
    expect(await rows(s.savings)).toEqual([]);
  });

  it("keeps an imported counterpart as an unapproved normal transaction when unlinking", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    await database.db.insert(transactions).values({
      accountId: s.savings,
      date: "2026-03-10",
      amount: 5000,
      importId: "bank-1",
      approved: false,
    });
    const half = await add(w, s, { accountId: s.checking, transferAccountId: s.savings });
    await database.db
      .update(transactions)
      .set({ approved: true })
      .where(eq(transactions.accountId, s.savings));
    await w.owner.patch(`${s.base}/transactions/${half.id}`, { transferAccountId: null });
    const [kept] = await rows(s.savings);
    expect(kept).toMatchObject({
      importId: "bank-1",
      transferTransactionId: null,
      approved: false,
    });
    expect(await reviewCount(w, s)).toBe(2);
  });

  it("retargets by unlinking and linking", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const half = await add(w, s, { accountId: s.checking, transferAccountId: s.savings });
    const moved = await json<Tx>(
      await w.owner.patch(`${s.base}/transactions/${half.id}`, { transferAccountId: s.loan }),
    );
    expect(moved.transferAccountId).toBe(s.loan);
    expect(await rows(s.savings)).toEqual([]);
    expect(await rows(s.loan)).toHaveLength(1);
  });

  it("refuses to turn a starting balance into a transfer", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const [start] = await database.db
      .select()
      .from(transactions)
      .where(and(eq(transactions.accountId, s.checking), eq(transactions.startingBalance, true)));
    // Accounts created without a balance have none: add one.
    const row =
      start ??
      (
        await database.db
          .insert(transactions)
          .values({
            accountId: s.checking,
            date: "2026-01-01",
            amount: 1000,
            startingBalance: true,
          })
          .returning()
      )[0];
    const res = await w.owner.patch(`${s.base}/transactions/${row?.id}`, {
      transferAccountId: s.savings,
    });
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({ error: "transfer_not_allowed" });
  });
});

describe("deleting transfers", () => {
  it("deletes both halves and remembers imported ones", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    await database.db.insert(transactions).values({
      accountId: s.savings,
      date: "2026-03-10",
      amount: 5000,
      importId: "bank-1",
    });
    const half = await add(w, s, { accountId: s.checking, transferAccountId: s.savings });
    expect((await w.owner.delete(`${s.base}/transactions/${half.id}`)).status).toBe(204);
    expect(await rows(s.checking)).toEqual([]);
    expect(await rows(s.savings)).toEqual([]);
    const ignored = await database.db
      .select()
      .from(ignoredImports)
      .where(inArray(ignoredImports.accountId, [s.checking, s.savings]));
    expect(ignored).toEqual([
      expect.objectContaining({ accountId: s.savings, importId: "bank-1" }),
    ]);
  });

  it("deletes both halves when the other half is deleted", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    await add(w, s, { accountId: s.checking, transferAccountId: s.savings });
    const [other] = await rows(s.savings);
    expect((await w.owner.delete(`${s.base}/transactions/${other?.id}`)).status).toBe(204);
    expect(await rows(s.checking)).toEqual([]);
  });

  it("unlinks the survivor when SQL deletes one half (FK on delete set null)", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const half = await add(w, s, { accountId: s.checking, transferAccountId: s.savings });
    await database.db.delete(transactions).where(eq(transactions.id, half.id));
    expect((await rows(s.savings))[0]?.transferTransactionId).toBeNull();
  });
});

describe("review and budget", () => {
  const month = async (w: World, s: Setup) =>
    json<{
      categories: Record<string, { activity: number; available: number }>;
      uncategorized: { count: number; sum: number };
    }>(await w.owner.get(`${s.base}/months/2026-03`));

  it("reviews an on-budget half towards a tracking account until it has a category", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const half = await add(w, s, { accountId: s.checking, transferAccountId: s.loan });
    // Uncategorized, towards a tracking account: to review; the tracking half never is.
    expect(await reviewCount(w, s)).toBe(1);
    expect((await month(w, s)).uncategorized).toEqual({ count: 1, sum: -5000 });
    const list = await json<{ transactions: Tx[] }>(
      await w.owner.get(`${s.base}/transactions?review=true`),
    );
    expect(list.transactions.map((t) => t.id)).toEqual([half.id]);
    await w.owner.patch(`${s.base}/transactions/${half.id}`, { categoryId: s.loanCategory });
    expect(await reviewCount(w, s)).toBe(0);
    expect((await month(w, s)).uncategorized).toEqual({ count: 0, sum: 0 });
  });

  it("reviews unapproved transfer halves, also between on-budget accounts", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    await add(w, s, { accountId: s.checking, transferAccountId: s.savings });
    await database.db.update(transactions).set({ approved: false });
    expect(await reviewCount(w, s)).toBe(2);
    // Approving clears them; no category is needed.
    const ids = (await database.db.select({ id: transactions.id }).from(transactions)).map(
      (r) => r.id,
    );
    await w.owner.post(`${s.base}/transactions/approve`, { ids });
    expect(await reviewCount(w, s)).toBe(0);
  });

  it("counts the categorized on-budget half as activity, never the tracking half", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    await add(w, s, {
      accountId: s.checking,
      transferAccountId: s.loan,
      categoryId: s.loanCategory,
      amount: -30000,
    });
    // On-budget -> on-budget moves no activity.
    await add(w, s, { accountId: s.checking, transferAccountId: s.savings, amount: -10000 });
    // A tracking-side half with a category (set directly) must not count either.
    await database.db
      .update(transactions)
      .set({ categoryId: s.food })
      .where(eq(transactions.accountId, s.loan));
    const m = await month(w, s);
    expect(m.categories[s.loanCategory]).toMatchObject({ activity: -30000, available: -30000 });
    expect(m.categories[s.food]).toMatchObject({ activity: 0, available: 0 });
  });
});
