import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  accounts,
  categories,
  categoryGroups,
  scheduledTransactions,
  transactions,
} from "../db/schema.ts";
import { createTestDatabase } from "../test/harness.ts";
import { createWorld, json, type World } from "../test/world.ts";
import { materializeDue } from "./materialize.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

/** The pinned "today" of the app under test. */
let now = "2026-03-10";
const world = () => createWorld(database, { today: () => now });
beforeEach(() => {
  now = "2026-03-10";
});

interface Schedule {
  id: string;
  accountId: string;
  accountName: string;
  accountClosed: boolean;
  transferAccountId: string | null;
  transferAccountName: string | null;
  nextDate: string;
  frequency: { unit: string; interval: number };
  endDate: string | null;
  amount: number;
  payeeId: string | null;
  payeeName: string | null;
  categoryId: string | null;
  categoryName: string | null;
  memo: string;
}
interface Saved {
  schedule: Schedule | null;
  entered: number;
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
  const [rent, loanCategory] = await database.db
    .insert(categories)
    .values([
      { workspaceId, groupId: group?.id, name: "Miete" },
      { workspaceId, groupId: group?.id, name: "Kredit" },
    ])
    .returning({ id: categories.id });
  return {
    checking: await mk("Giro", "checking"),
    savings: await mk("Tagesgeld", "savings"),
    loan: await mk("Darlehen", "loan"),
    rent: rent?.id as string,
    loanCategory: loanCategory?.id as string,
    base: `/workspaces/${workspaceId}/scheduled-transactions`,
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;

const create = async (w: World, s: Setup, body: Record<string, unknown>) => {
  const res = await w.owner.post(s.base, {
    accountId: s.checking,
    date: "2026-03-20",
    amount: -80000,
    frequency: { unit: "month", interval: 1 },
    ...body,
  });
  expect(res.status).toBe(201);
  return json<Saved>(res);
};
const txs = (accountId: string) =>
  database.db
    .select()
    .from(transactions)
    .where(eq(transactions.accountId, accountId))
    .orderBy(transactions.date);
const run = (w: World) => materializeDue(database.db, { today: now, workspaceId: w.home });

describe("scheduled transaction routes", () => {
  it("creates, lists, patches and deletes a schedule", async () => {
    const w = await world();
    const s = await setup(w);
    const { schedule, entered } = await create(w, s, {
      payeeName: "Vermieter",
      categoryId: s.rent,
      memo: "Miete",
    });
    expect(entered).toBe(0);
    expect(schedule).toMatchObject({
      accountName: "Giro",
      accountClosed: false,
      nextDate: "2026-03-20",
      frequency: { unit: "month", interval: 1 },
      endDate: null,
      amount: -80000,
      payeeName: "Vermieter",
      categoryName: "Miete",
      memo: "Miete",
      transferAccountId: null,
    });
    expect(await txs(s.checking)).toHaveLength(0);

    const list = await json<{ scheduledTransactions: Schedule[] }>(await w.owner.get(s.base));
    expect(list.scheduledTransactions.map((x) => x.id)).toEqual([schedule?.id]);

    const patched = await w.owner.patch(`${s.base}/${schedule?.id}`, {
      amount: -85000,
      frequency: { unit: "week", interval: 2 },
      endDate: "2026-12-31",
      memo: "",
    });
    expect(patched.status).toBe(200);
    expect((await json<Saved>(patched)).schedule).toMatchObject({
      amount: -85000,
      frequency: { unit: "week", interval: 2 },
      endDate: "2026-12-31",
      memo: "",
      nextDate: "2026-03-20",
    });

    expect((await w.owner.delete(`${s.base}/${schedule?.id}`)).status).toBe(204);
    expect((await w.owner.delete(`${s.base}/${schedule?.id}`)).status).toBe(404);
    expect(
      (await json<{ scheduledTransactions: Schedule[] }>(await w.owner.get(s.base)))
        .scheduledTransactions,
    ).toEqual([]);
  });

  it("filters by account, also for the other side of a transfer", async () => {
    const w = await world();
    const s = await setup(w);
    await create(w, s, { transferAccountId: s.savings, amount: -5000 });
    await create(w, s, { accountId: s.savings, amount: -100 });
    const ids = async (accountId: string) =>
      (
        await json<{ scheduledTransactions: Schedule[] }>(
          await w.owner.get(`${s.base}?accountId=${accountId}`),
        )
      ).scheduledTransactions.map((x) => x.amount);
    expect(await ids(s.checking)).toEqual([-5000]);
    expect((await ids(s.savings)).sort()).toEqual([-5000, -100].sort());
    expect(await ids(s.loan)).toEqual([]);
  });

  it("lets viewers read but not write", async () => {
    const w = await world();
    const s = await setup(w);
    const { schedule } = await create(w, s, {});
    expect((await w.viewer.get(s.base)).status).toBe(200);
    expect(
      (
        await w.viewer.post(s.base, {
          accountId: s.checking,
          date: "2026-04-01",
          amount: 1,
          frequency: { unit: "once" },
        })
      ).status,
    ).toBe(403);
    expect((await w.viewer.patch(`${s.base}/${schedule?.id}`, { amount: 2 })).status).toBe(403);
    expect((await w.viewer.delete(`${s.base}/${schedule?.id}`)).status).toBe(403);
    expect((await w.viewer.post(`${s.base}/${schedule?.id}/skip`)).status).toBe(403);
    expect((await w.viewer.post(`${s.base}/${schedule?.id}/enter-now`)).status).toBe(403);
    expect((await w.outsider.get(s.base)).status).toBe(404);
  });

  it("scopes ids to the budget", async () => {
    const w = await world();
    const s = await setup(w);
    const o = await setup(w, w.other);
    const { schedule } = await create(w, s, {});
    // Foreign path ids are not found, in both directions.
    for (const call of [
      () => w.owner.patch(`${o.base}/${schedule?.id}`, { amount: 1 }),
      () => w.owner.delete(`${o.base}/${schedule?.id}`),
      () => w.owner.post(`${o.base}/${schedule?.id}/skip`),
      () => w.owner.post(`${o.base}/${schedule?.id}/enter-now`),
    ]) {
      expect((await call()).status).toBe(404);
    }
    expect((await w.owner.patch(`${s.base}/not-a-uuid`, { amount: 1 })).status).toBe(404);
    // Foreign references in the body are rejected.
    const body = { date: "2026-04-01", amount: -1, frequency: { unit: "once" } };
    const res = await w.owner.post(s.base, { ...body, accountId: o.checking });
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({ error: "invalid_reference", field: "accountId" });
    const category = await w.owner.post(s.base, {
      ...body,
      accountId: s.checking,
      categoryId: o.rent,
    });
    expect(await json(category)).toEqual({ error: "invalid_reference", field: "categoryId" });
    const target = await w.owner.post(s.base, {
      ...body,
      accountId: s.checking,
      transferAccountId: o.savings,
    });
    expect(await json(target)).toEqual({ error: "invalid_reference", field: "transferAccountId" });
    expect(
      (await w.owner.patch(`${s.base}/${schedule?.id}`, { accountId: o.checking })).status,
    ).toBe(400);
  });

  it("applies the category and transfer rules", async () => {
    const w = await world();
    const s = await setup(w);
    const body = { date: "2026-04-01", amount: -1000, frequency: { unit: "once" } };
    const post = async (extra: Record<string, unknown>) => {
      const res = await w.owner.post(s.base, { ...body, accountId: s.checking, ...extra });
      return { status: res.status, body: await json(res) };
    };
    // Tracking account: no category.
    expect(await post({ accountId: s.loan, categoryId: s.rent })).toMatchObject({
      status: 400,
      body: { error: "category_not_allowed" },
    });
    // Between two on-budget accounts: no category, no payee.
    expect(await post({ transferAccountId: s.savings, categoryId: s.rent })).toMatchObject({
      status: 400,
      body: { error: "category_not_allowed" },
    });
    expect(await post({ transferAccountId: s.savings, payeeName: "X" })).toMatchObject({
      status: 400,
    });
    expect(await post({ transferAccountId: s.checking })).toMatchObject({
      status: 400,
      body: { error: "same_account" },
    });
    // On-budget -> tracking: category allowed.
    expect(await post({ transferAccountId: s.loan, categoryId: s.loanCategory })).toMatchObject({
      status: 201,
      body: { schedule: { transferAccountName: "Darlehen", categoryName: "Kredit" } },
    });
    // Closed accounts are refused.
    await database.db
      .update(accounts)
      .set({ closedAt: new Date() })
      .where(eq(accounts.id, s.savings));
    expect(await post({ accountId: s.savings })).toMatchObject({
      status: 409,
      body: { error: "account_closed" },
    });
    expect(await post({ transferAccountId: s.savings })).toMatchObject({
      status: 409,
      body: { error: "account_closed" },
    });
    // End before start, interval below 1.
    expect((await post({ endDate: "2026-03-01", frequency: { unit: "month" } })).status).toBe(400);
    expect((await post({ frequency: { unit: "week", interval: 0 } })).status).toBe(400);
  });

  it("drops a category a patch makes impossible, and refuses an explicit one", async () => {
    const w = await world();
    const s = await setup(w);
    const { schedule } = await create(w, s, { categoryId: s.rent });
    const patched = await w.owner.patch(`${s.base}/${schedule?.id}`, {
      transferAccountId: s.savings,
    });
    expect((await json<Saved>(patched)).schedule).toMatchObject({
      transferAccountId: s.savings,
      categoryId: null,
      payeeId: null,
    });
    const refused = await w.owner.patch(`${s.base}/${schedule?.id}`, { categoryId: s.rent });
    expect(refused.status).toBe(400);
  });
});

describe("entering occurrences", () => {
  it("enters a first occurrence that is already due and advances the schedule", async () => {
    const w = await world();
    const s = await setup(w);
    const saved = await create(w, s, {
      date: "2026-03-10",
      payeeName: "Vermieter",
      categoryId: s.rent,
      memo: "Miete",
    });
    expect(saved.entered).toBe(1);
    expect(saved.schedule?.nextDate).toBe("2026-04-10");
    const [row] = await txs(s.checking);
    expect(row).toMatchObject({
      date: "2026-03-10",
      amount: -80000,
      categoryId: s.rent,
      memo: "Miete",
      cleared: "uncleared",
      approved: true,
      fromSchedule: true,
      importId: null,
    });
    expect(row?.payeeId).toBe(saved.schedule?.payeeId);
    // The list marks it.
    const list = await json<{ transactions: { fromSchedule: boolean }[] }>(
      await w.owner.get(`/workspaces/${w.home}/transactions`),
    );
    expect(list.transactions[0]?.fromSchedule).toBe(true);
  });

  it("catches up all missed occurrences in order", async () => {
    const w = await world();
    const s = await setup(w);
    const saved = await create(w, s, {
      date: "2026-02-10",
      frequency: { unit: "week", interval: 1 },
    });
    expect(saved.entered).toBe(5);
    expect((await txs(s.checking)).map((t) => t.date)).toEqual([
      "2026-02-10",
      "2026-02-17",
      "2026-02-24",
      "2026-03-03",
      "2026-03-10",
    ]);
    expect(saved.schedule?.nextDate).toBe("2026-03-17");
  });

  it("keeps the anchor day across short months and stops at the end date", async () => {
    const w = await world();
    const s = await setup(w);
    const saved = await create(w, s, {
      date: "2026-01-31",
      endDate: "2026-03-31",
      frequency: { unit: "month", interval: 1 },
    });
    expect(saved.entered).toBe(2);
    expect((await txs(s.checking)).map((t) => t.date)).toEqual(["2026-01-31", "2026-02-28"]);
    expect(saved.schedule?.nextDate).toBe("2026-03-31");

    now = "2026-05-01";
    expect(await run(w)).toBe(1);
    expect((await txs(s.checking)).map((t) => t.date)).toEqual([
      "2026-01-31",
      "2026-02-28",
      "2026-03-31",
    ]);
    // Finished: the schedule is gone, the transactions stay.
    expect(await database.db.select().from(scheduledTransactions)).toHaveLength(0);
    expect(await run(w)).toBe(0);
  });

  it("enters a one-off schedule once and removes it", async () => {
    const w = await world();
    const s = await setup(w);
    const future = await create(w, s, { date: "2026-03-15", frequency: { unit: "once" } });
    expect(future.entered).toBe(0);
    expect(future.schedule?.frequency.unit).toBe("once");
    expect(await txs(s.checking)).toHaveLength(0);
    now = "2026-03-15";
    expect(await run(w)).toBe(1);
    expect(await txs(s.checking)).toHaveLength(1);
    expect(await database.db.select().from(scheduledTransactions)).toHaveLength(0);

    const past = await create(w, s, { date: "2026-03-01", frequency: { unit: "once" } });
    expect(past).toMatchObject({ entered: 1, schedule: null });
  });

  it("is idempotent, also when runs overlap", async () => {
    const w = await world();
    const s = await setup(w);
    await create(w, s, { date: "2026-04-01", frequency: { unit: "week", interval: 1 } });
    now = "2026-04-30";
    const totals = await Promise.all([run(w), run(w), run(w)]);
    expect(totals.reduce((a, b) => a + b, 0)).toBe(5);
    expect(await txs(s.checking)).toHaveLength(5);
    expect(await run(w)).toBe(0);
    expect(await txs(s.checking)).toHaveLength(5);
  });

  it("enters a recurring transfer as two marked halves", async () => {
    const w = await world();
    const s = await setup(w);
    const saved = await create(w, s, {
      date: "2026-03-10",
      amount: -30000,
      transferAccountId: s.loan,
      categoryId: s.loanCategory,
      memo: "Rate",
    });
    expect(saved.entered).toBe(1);
    const [half] = await txs(s.checking);
    const [other] = await txs(s.loan);
    expect(half).toMatchObject({
      amount: -30000,
      categoryId: s.loanCategory,
      approved: true,
      fromSchedule: true,
      transferTransactionId: other?.id,
    });
    expect(other).toMatchObject({
      amount: 30000,
      categoryId: null,
      approved: true,
      fromSchedule: true,
      transferTransactionId: half?.id,
    });
  });

  it("leaves schedules of closed accounts alone until the account is open again", async () => {
    const w = await world();
    const s = await setup(w);
    await create(w, s, { date: "2026-04-01", frequency: { unit: "month", interval: 1 } });
    await create(w, s, { accountId: s.savings, date: "2026-04-01", amount: 5 });
    await database.db
      .update(accounts)
      .set({ closedAt: new Date() })
      .where(eq(accounts.id, s.checking));
    now = "2026-05-15";
    expect(await run(w)).toBe(2);
    expect(await txs(s.checking)).toHaveLength(0);
    expect(await txs(s.savings)).toHaveLength(2);
    await database.db.update(accounts).set({ closedAt: null }).where(eq(accounts.id, s.checking));
    expect(await run(w)).toBe(2);
    expect(await txs(s.checking)).toHaveLength(2);
  });

  it("skips a schedule whose transfer target is closed and still runs the others", async () => {
    const w = await world();
    const s = await setup(w);
    await create(w, s, { date: "2026-04-01", transferAccountId: s.savings, amount: -100 });
    await create(w, s, { date: "2026-04-01", amount: -200 });
    await database.db
      .update(accounts)
      .set({ closedAt: new Date() })
      .where(eq(accounts.id, s.savings));
    now = "2026-04-02";
    const warnings: object[] = [];
    const entered = await materializeDue(database.db, {
      today: now,
      log: { warn: (o) => warnings.push(o) },
    });
    expect(entered).toBe(1);
    expect(warnings).toHaveLength(1);
    expect((await txs(s.checking)).map((t) => t.amount)).toEqual([-200]);
    const rows = await database.db.select().from(scheduledTransactions);
    expect(rows.map((r) => r.nextDate).sort()).toEqual(["2026-04-01", "2026-05-01"]);
  });
});

describe("skip and enter now", () => {
  it("skips the next occurrence without creating a transaction", async () => {
    const w = await world();
    const s = await setup(w);
    const { schedule } = await create(w, s, { date: "2026-01-31", endDate: "2026-12-31" });
    // The catch-up already ran for Jan 31 and Feb 28; skip the March one.
    expect(schedule?.nextDate).toBe("2026-03-31");
    const res = await w.owner.post(`${s.base}/${schedule?.id}/skip`);
    expect(res.status).toBe(200);
    expect((await json<{ schedule: Schedule }>(res)).schedule.nextDate).toBe("2026-04-30");
    expect(await txs(s.checking)).toHaveLength(2);
  });

  it("skipping the last occurrence finishes the schedule", async () => {
    const w = await world();
    const s = await setup(w);
    const { schedule } = await create(w, s, { frequency: { unit: "once" } });
    const res = await w.owner.post(`${s.base}/${schedule?.id}/skip`);
    expect((await json<{ schedule: Schedule | null }>(res)).schedule).toBeNull();
    expect(await txs(s.checking)).toHaveLength(0);
  });

  it("enters the next occurrence with its scheduled date", async () => {
    const w = await world();
    const s = await setup(w);
    const { schedule } = await create(w, s, { date: "2026-03-25", categoryId: s.rent });
    const res = await w.owner.post(`${s.base}/${schedule?.id}/enter-now`);
    expect(res.status).toBe(200);
    const body = await json<{ schedule: Schedule; transactionId: string }>(res);
    expect(body.schedule.nextDate).toBe("2026-04-25");
    const [row] = await txs(s.checking);
    expect(row).toMatchObject({
      id: body.transactionId,
      date: "2026-03-25",
      approved: true,
      fromSchedule: true,
    });
  });

  it("refuses to enter into a closed account", async () => {
    const w = await world();
    const s = await setup(w);
    const { schedule } = await create(w, s, {});
    await database.db
      .update(accounts)
      .set({ closedAt: new Date() })
      .where(eq(accounts.id, s.checking));
    const res = await w.owner.post(`${s.base}/${schedule?.id}/enter-now`);
    expect(res.status).toBe(409);
    const [row] = await database.db.select().from(scheduledTransactions);
    expect(row?.nextDate).toBe("2026-03-20");
  });
});
