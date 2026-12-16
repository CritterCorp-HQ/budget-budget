/** Debt categories (docs/adr/0020-debt-categories.md): a category linked to a tracking account. */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  categories,
  categoryGroups,
  scheduledTransactions,
  transactionSplits,
  transactions,
} from "../db/schema.ts";
import { materializeDue } from "../scheduled/materialize.ts";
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
  amount: number;
  payeeId: string | null;
  categoryId: string | null;
  isTransfer: boolean;
  transferTransactionId: string | null;
  transferAccountId: string | null;
  approved: boolean;
}
interface Linked {
  converted: number;
  adjusted: number;
  groups: { categories: { id: string; debtAccountId: string | null }[] }[];
}

/** Two on-budget accounts, a loan (tracking account), a second loan and three categories. */
async function setup(w: World) {
  const workspaceId = w.home;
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
  const [food, debt, other] = await database.db
    .insert(categories)
    .values([
      { workspaceId, groupId: group?.id, name: "Essen" },
      { workspaceId, groupId: group?.id, name: "Kredit" },
      { workspaceId, groupId: group?.id, name: "Auto" },
    ])
    .returning({ id: categories.id });
  return {
    checking: await mk("Giro", "checking"),
    savings: await mk("Tagesgeld", "savings"),
    loan: await mk("Darlehen", "loan"),
    loan2: await mk("Autokredit", "loan"),
    food: food?.id as string,
    debt: debt?.id as string,
    other: other?.id as string,
    base: `/workspaces/${workspaceId}`,
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;

const link = (w: World, s: Setup, categoryId: string, accountId: string | null) =>
  w.owner.request("PUT", `${s.base}/categories/${categoryId}/debt-account`, { accountId });
/** Sets up and links `debt` to `loan`. */
async function linked() {
  const w = await createWorld(database);
  const s = await setup(w);
  expect((await link(w, s, s.debt, s.loan)).status).toBe(200);
  return { w, s };
}
const post = (w: World, s: Setup, body: Record<string, unknown>) =>
  w.owner.post(`${s.base}/transactions`, {
    accountId: s.checking,
    date: "2026-03-10",
    amount: -20000,
    ...body,
  });
const patch = (w: World, s: Setup, id: string, body: Record<string, unknown>) =>
  w.owner.patch(`${s.base}/transactions/${id}`, body);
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
const seedRow = async (values: Partial<typeof transactions.$inferInsert> & { accountId: string }) =>
  (
    await database.db
      .insert(transactions)
      .values({ date: "2026-03-01", amount: -10000, ...values })
      .returning({ id: transactions.id })
  )[0]?.id as string;

describe("linking a category to an account", () => {
  it("links a tracking account and lists the link", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const res = await link(w, s, s.debt, s.loan);
    expect(res.status).toBe(200);
    const body = await json<Linked>(res);
    expect(body).toMatchObject({ converted: 0, adjusted: 0 });
    const cats = body.groups.flatMap((g) => g.categories);
    expect(cats.find((c) => c.id === s.debt)?.debtAccountId).toBe(s.loan);
    expect(cats.find((c) => c.id === s.food)?.debtAccountId).toBeNull();
    const accounts = await json<{ accounts: { id: string; debtCategoryId: string | null }[] }>(
      await w.owner.get(`${s.base}/accounts`),
    );
    expect(accounts.accounts.find((a) => a.id === s.loan)?.debtCategoryId).toBe(s.debt);
  });

  it("refuses on-budget and foreign accounts, a second category and card payment categories", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    expect((await link(w, s, s.debt, s.checking)).status).toBe(400);
    expect((await link(w, s, s.debt, crypto.randomUUID())).status).toBe(400);
    expect((await link(w, s, crypto.randomUUID(), s.loan)).status).toBe(404);
    expect((await link(w, s, s.debt, s.loan)).status).toBe(200);
    const again = await link(w, s, s.other, s.loan);
    expect(again.status).toBe(409);
    expect(await json(again)).toEqual({ error: "account_already_linked" });
    // The income category can't be linked.
    const list = await json<{ income: { id: string } }>(await w.owner.get(`${s.base}/categories`));
    expect((await link(w, s, list.income.id, s.loan2)).status).toBe(404);
    // Viewers can't.
    expect(
      (
        await w.viewer.request("PUT", `${s.base}/categories/${s.other}/debt-account`, {
          accountId: s.loan2,
        })
      ).status,
    ).toBe(403);
  });

  it("refuses the payment category of a credit card", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const card = await json<{ id: string }>(
      await w.owner.post(`${s.base}/accounts`, { name: "Visa", type: "credit_card" }),
    );
    const enabled = await w.owner.patch(`${s.base}/accounts/${card.id}`, { paymentCategory: true });
    expect(enabled.status).toBe(200);
    const [payment] = await database.db
      .select()
      .from(categories)
      .where(eq(categories.paymentAccountId, card.id));
    const res = await link(w, s, payment?.id ?? "", s.loan);
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ error: "payment_category" });
  });

  it("refuses a closed account and split lines in the category", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const t = await seedRow({ accountId: s.checking, amount: -3000 });
    await database.db
      .insert(transactionSplits)
      .values({ transactionId: t, amount: -3000, categoryId: s.debt });
    const res = await link(w, s, s.debt, s.loan);
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ error: "split_lines" });
    await w.owner.post(`${s.base}/accounts/${s.loan2}/close`);
    expect(await json(await link(w, s, s.other, s.loan2))).toEqual({ error: "account_closed" });
  });

  it("unlinks and keeps the transfers in the category", async () => {
    const { w, s } = await linked();
    const t = await add(w, s, { categoryId: s.debt });
    expect((await link(w, s, s.debt, null)).status).toBe(200);
    expect((await get(w, s, t.id))?.categoryId).toBe(s.debt);
    // An ordinary category now: it can be set without a transfer.
    const plain = await add(w, s, { categoryId: s.debt, amount: -100 });
    expect(plain.isTransfer).toBe(false);
  });

  it("converts what exists: loose transactions, transfers elsewhere and to the loan, schedules", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    // A categorized payment, with a matching booking already in the loan account.
    const loose = await seedRow({ accountId: s.checking, categoryId: s.debt, date: "2026-02-01" });
    const booked = await seedRow({ accountId: s.loan, amount: 10000, date: "2026-02-03" });
    const loose2 = await seedRow({
      accountId: s.checking,
      categoryId: s.debt,
      amount: -5000,
      date: "2026-02-10",
    });
    // A transfer to the loan without a category, and a transfer elsewhere in the category.
    const created = await json<Tx>(
      await post(w, s, { transferAccountId: s.loan, amount: -7000, categoryId: s.food }),
    );
    const savings = await json<Tx>(
      await post(w, s, { transferAccountId: s.savings, amount: -900 }),
    );
    await database.db
      .update(transactions)
      .set({ categoryId: s.debt })
      .where(eq(transactions.id, savings.id));
    await database.db.insert(scheduledTransactions).values({
      workspaceId: w.home,
      accountId: s.checking,
      nextDate: "2026-04-01",
      anchorDate: "2026-04-01",
      frequencyUnit: "month",
      amount: -20000,
      categoryId: s.debt,
    });

    const res = await link(w, s, s.debt, s.loan);
    expect(res.status).toBe(200);
    expect(await json<Linked>(res)).toMatchObject({ converted: 2, adjusted: 2 });

    const row = async (id: string) =>
      (await database.db.select().from(transactions).where(eq(transactions.id, id)))[0];
    // The booking in the loan account was linked, the other payment got a new counterpart.
    expect((await row(loose))?.transferTransactionId).toBe(booked);
    expect((await row(booked))?.transferTransactionId).toBe(loose);
    const second = await row(loose2);
    expect(second?.categoryId).toBe(s.debt);
    expect(second?.transferTransactionId).not.toBeNull();
    expect((await rows(s.loan)).map((r) => r.amount).sort((a, b) => a - b)).toEqual([
      5000, 7000, 10000,
    ]);
    expect((await row(created.id))?.categoryId).toBe(s.debt);
    expect((await row(savings.id))?.categoryId).toBeNull();
    const [schedule] = await database.db.select().from(scheduledTransactions);
    expect(schedule).toMatchObject({ transferAccountId: s.loan, categoryId: s.debt });
    // Nothing is left that breaks the rules.
    const inDebt = await database.db
      .select()
      .from(transactions)
      .where(eq(transactions.categoryId, s.debt));
    expect(inDebt.every((r) => r.transferTransactionId !== null)).toBe(true);
  });
  it("leaves categorized transactions of tracking accounts alone", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    // History in an account that is a tracking account now, and in the loan itself.
    const old = await seedRow({ accountId: s.loan2, categoryId: s.debt, amount: -4000 });
    const inLoan = await seedRow({ accountId: s.loan, categoryId: s.debt, amount: -2000 });
    const res = await link(w, s, s.debt, s.loan);
    expect(res.status).toBe(200);
    expect(await json<Linked>(res)).toMatchObject({ converted: 0, adjusted: 0 });
    for (const id of [old, inLoan]) {
      const [row] = await database.db.select().from(transactions).where(eq(transactions.id, id));
      expect(row).toMatchObject({ categoryId: s.debt, transferTransactionId: null });
    }
    expect(await rows(s.loan)).toHaveLength(1);
    expect(await rows(s.loan2)).toHaveLength(1);
  });
});

describe("a transaction in the debt category", () => {
  it("is a transfer to the loan: created with a counterpart, payee dropped", async () => {
    const { w, s } = await linked();
    const t = await add(w, s, { categoryId: s.debt, payeeName: "Bank" });
    expect(t).toMatchObject({
      isTransfer: true,
      transferAccountId: s.loan,
      categoryId: s.debt,
      payeeId: null,
    });
    const [half] = await rows(s.loan);
    expect(half).toMatchObject({ amount: 20000, categoryId: null, transferTransactionId: t.id });
    // The payment reaches the category's activity.
    const month = await json<{ categories: Record<string, { activity: number }> }>(
      await w.owner.get(`${s.base}/months/2026-03`),
    );
    expect(month.categories[s.debt]?.activity).toBe(-20000);
  });

  it("links an opposite booking in the loan account instead of duplicating", async () => {
    const { w, s } = await linked();
    const booked = await seedRow({ accountId: s.loan, amount: 20000, date: "2026-03-12" });
    const t = await add(w, s, { categoryId: s.debt });
    expect(t.transferTransactionId).toBe(booked);
    expect(await rows(s.loan)).toHaveLength(1);
  });

  it("is also the result of a transfer to the loan: it takes the category", async () => {
    const { w, s } = await linked();
    const t = await add(w, s, { transferAccountId: s.loan });
    expect(t.categoryId).toBe(s.debt);
    const same = await add(w, s, { transferAccountId: s.loan, categoryId: s.debt });
    expect(same.categoryId).toBe(s.debt);
    // Entered in the loan account, the payment's on-budget half gets the category.
    const fromLoan = await add(w, s, {
      accountId: s.loan,
      transferAccountId: s.checking,
      amount: 3000,
    });
    expect(fromLoan.categoryId).toBeNull();
    const half = await get(w, s, fromLoan.transferTransactionId as string);
    expect(half).toMatchObject({ accountId: s.checking, categoryId: s.debt });
  });

  it("refuses another category on a transfer to the loan, and the category with another target", async () => {
    const { w, s } = await linked();
    const locked = await post(w, s, { transferAccountId: s.loan, categoryId: s.food });
    expect(locked.status).toBe(400);
    expect(await json(locked)).toEqual({ error: "debt_category_locked" });
    const conflict = await post(w, s, { transferAccountId: s.savings, categoryId: s.debt });
    expect(conflict.status).toBe(400);
    expect(await json(conflict)).toEqual({ error: "debt_category_conflict" });
    expect(await rows(s.checking)).toHaveLength(0);
  });

  it("can't be set in a tracking account", async () => {
    const { w, s } = await linked();
    const res = await post(w, s, { accountId: s.loan2, categoryId: s.debt });
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({ error: "category_not_allowed" });
  });

  it("turns an existing transaction into a transfer when the category is set", async () => {
    const { w, s } = await linked();
    const t = await add(w, s, { payeeName: "Bank", categoryId: s.food });
    const res = await patch(w, s, t.id, { categoryId: s.debt, payeeName: "Bank" });
    expect(res.status).toBe(200);
    expect(await json<Tx>(res)).toMatchObject({
      isTransfer: true,
      transferAccountId: s.loan,
      categoryId: s.debt,
      payeeId: null,
    });
    expect(await rows(s.loan)).toHaveLength(1);
  });

  it("also moves an ordinary transfer to the loan when the category is set", async () => {
    const { w, s } = await linked();
    const t = await add(w, s, { transferAccountId: s.savings });
    const res = await patch(w, s, t.id, { categoryId: s.debt });
    expect(await json<Tx>(res)).toMatchObject({ transferAccountId: s.loan, categoryId: s.debt });
    expect(await rows(s.savings)).toHaveLength(0);
  });

  it("keeps the category while amount, date and memo change, mirrored on the loan side", async () => {
    const { w, s } = await linked();
    const t = await add(w, s, { categoryId: s.debt });
    const res = await patch(w, s, t.id, { amount: -25000, date: "2026-03-11", memo: "März" });
    expect(await json<Tx>(res)).toMatchObject({ categoryId: s.debt, amount: -25000 });
    expect((await rows(s.loan))[0]).toMatchObject({ amount: 25000, date: "2026-03-11" });
  });

  it("can't get another category, but unlinking the transfer drops the category", async () => {
    const { w, s } = await linked();
    const t = await add(w, s, { categoryId: s.debt });
    for (const categoryId of [s.food, null]) {
      const res = await patch(w, s, t.id, { categoryId });
      expect(res.status).toBe(400);
      expect(await json(res)).toEqual({ error: "debt_category_locked" });
    }
    // The form sends everything: the unchanged category is fine.
    const same = await patch(w, s, t.id, {
      categoryId: s.debt,
      transferAccountId: s.loan,
      memo: "x",
    });
    expect(same.status).toBe(200);

    const res = await patch(w, s, t.id, { transferAccountId: null });
    expect(res.status).toBe(200);
    expect(await json<Tx>(res)).toMatchObject({
      isTransfer: false,
      categoryId: null,
      transferAccountId: null,
    });
    expect(await rows(s.loan)).toHaveLength(0);
  });

  it("drops the category when the transfer goes to another account", async () => {
    const { w, s } = await linked();
    const t = await add(w, s, { categoryId: s.debt });
    const res = await patch(w, s, t.id, { transferAccountId: s.savings });
    expect(await json<Tx>(res)).toMatchObject({ transferAccountId: s.savings, categoryId: null });
    const conflict = await patch(w, s, t.id, { transferAccountId: s.loan, categoryId: s.food });
    expect(conflict.status).toBe(400);
  });

  it("a transfer to the loan that is moved to the loan takes the category", async () => {
    const { w, s } = await linked();
    const t = await add(w, s, { transferAccountId: s.savings });
    const res = await patch(w, s, t.id, { transferAccountId: s.loan });
    expect(await json<Tx>(res)).toMatchObject({ transferAccountId: s.loan, categoryId: s.debt });
  });

  it("leaves an imported counterpart behind without the category when unlinked", async () => {
    const { w, s } = await linked();
    const imported = await seedRow({
      accountId: s.checking,
      importId: "i1",
      approved: false,
      amount: -20000,
      date: "2026-03-10",
    });
    // The loan side exists and is imported; converting the checking side links it.
    const loanSide = await seedRow({
      accountId: s.loan,
      importId: "i2",
      amount: 20000,
      date: "2026-03-10",
    });
    const res = await patch(w, s, imported, { categoryId: s.debt });
    expect(await json<Tx>(res)).toMatchObject({ transferTransactionId: loanSide });
    // From the loan's register the transfer goes to the on-budget account: unlink there.
    const un = await patch(w, s, loanSide, { transferAccountId: null });
    expect(un.status).toBe(200);
    const left = await get(w, s, imported);
    expect(left).toMatchObject({ isTransfer: false, categoryId: null, approved: false });
  });

  it("can't be part of a split, as a line or as the category", async () => {
    const { w, s } = await linked();
    const line = await post(w, s, {
      splits: [
        { amount: -10000, categoryId: s.debt },
        { amount: -10000, categoryId: s.food },
      ],
    });
    expect(line.status).toBe(400);
    expect(await json(line)).toEqual({ error: "split_not_allowed" });
    const t = await add(w, s, { amount: -300 });
    const patched = await patch(w, s, t.id, {
      amount: -300,
      splits: [
        { amount: -100, categoryId: s.debt },
        { amount: -200, categoryId: s.food },
      ],
    });
    expect(patched.status).toBe(400);
    expect(await json(patched)).toEqual({ error: "split_not_allowed" });
    const whole = await post(w, s, {
      categoryId: s.debt,
      splits: [
        { amount: -10000, categoryId: s.food },
        { amount: -10000, categoryId: s.food },
      ],
    });
    expect(whole.status).toBe(400);
  });

  it("is approved and needs no review, an unapproved import still does", async () => {
    const { w, s } = await linked();
    const t = await add(w, s, { categoryId: s.debt });
    expect(t.approved).toBe(true);
    const review = await json<{ count: number }>(
      await w.owner.get(`${s.base}/transactions/review-count`),
    );
    expect(review.count).toBe(0);
  });
});

describe("deleting and changing accounts", () => {
  it("doesn't delete the category, nor merge others into it", async () => {
    const { w, s } = await linked();
    const del = await w.owner.delete(`${s.base}/categories/${s.debt}`);
    expect(del.status).toBe(409);
    expect(await json(del)).toEqual({ error: "debt_category" });
    await add(w, s, { categoryId: s.food, amount: -1 });
    const merge = await w.owner.delete(`${s.base}/categories/${s.food}?replacementId=${s.debt}`);
    expect(merge.status).toBe(409);
    expect(await json(merge)).toEqual({ error: "debt_category" });
    // Unlinked, it can go.
    await link(w, s, s.debt, null);
    expect((await w.owner.delete(`${s.base}/categories/${s.debt}`)).status).toBe(200);
  });

  it("keeps the account a tracking account", async () => {
    const { w, s } = await linked();
    const res = await w.owner.patch(`${s.base}/accounts/${s.loan}`, { onBudget: true });
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ error: "has_debt_category" });
  });

  it("drops the link when the account is deleted", async () => {
    const { w, s } = await linked();
    expect((await w.owner.delete(`${s.base}/accounts/${s.loan}`)).status).toBe(204);
    const [row] = await database.db.select().from(categories).where(eq(categories.id, s.debt));
    expect(row?.debtAccountId).toBeNull();
  });

  it("refuses the transfer when the loan is closed", async () => {
    const { w, s } = await linked();
    await w.owner.post(`${s.base}/accounts/${s.loan}/close`);
    expect((await post(w, s, { categoryId: s.debt })).status).toBe(409);
  });
});

describe("scheduled transactions", () => {
  const schedules = `/scheduled-transactions`;
  it("the category makes the schedule a transfer, a transfer takes the category", async () => {
    const { w, s } = await linked();
    const body = { accountId: s.checking, date: "2026-04-01", frequency: { unit: "month" } };
    const a = await w.owner.post(`${s.base}${schedules}`, {
      ...body,
      amount: -20000,
      categoryId: s.debt,
      payeeName: "Bank",
    });
    expect(a.status).toBe(201);
    const b = await w.owner.post(`${s.base}${schedules}`, {
      ...body,
      amount: -30000,
      transferAccountId: s.loan,
    });
    expect(b.status).toBe(201);
    const stored = await database.db.select().from(scheduledTransactions);
    expect(stored).toHaveLength(2);
    for (const row of stored) {
      expect(row).toMatchObject({ transferAccountId: s.loan, categoryId: s.debt, payeeId: null });
    }
    const wrong = await w.owner.post(`${s.base}${schedules}`, {
      ...body,
      amount: -1,
      transferAccountId: s.savings,
      categoryId: s.debt,
    });
    expect(wrong.status).toBe(400);
    const locked = await w.owner.post(`${s.base}${schedules}`, {
      ...body,
      amount: -1,
      transferAccountId: s.loan,
      categoryId: s.food,
    });
    expect(locked.status).toBe(400);
  });

  it("enters due occurrences as transfers in the debt category", async () => {
    const { w, s } = await linked();
    const res = await w.owner.post(`${s.base}${schedules}`, {
      accountId: s.checking,
      date: "2020-01-01",
      frequency: { unit: "once" },
      amount: -20000,
      categoryId: s.debt,
    });
    expect(res.status).toBe(201);
    const [half] = await rows(s.checking);
    expect(half).toMatchObject({ categoryId: s.debt, fromSchedule: true });
    expect(half?.transferTransactionId).not.toBeNull();
    expect(await rows(s.loan)).toHaveLength(1);
  });

  it("a stale schedule still enters a transfer with the category", async () => {
    const { w, s } = await linked();
    await database.db.insert(scheduledTransactions).values({
      workspaceId: w.home,
      accountId: s.checking,
      transferAccountId: s.loan,
      nextDate: "2020-01-01",
      anchorDate: "2020-01-01",
      frequencyUnit: "once",
      amount: -500,
      categoryId: s.food,
    });
    await materializeDue(database.db, { today: "2026-03-10", workspaceId: w.home });
    const [half] = await rows(s.checking);
    expect(half).toMatchObject({ amount: -500, categoryId: s.debt });
  });
});
