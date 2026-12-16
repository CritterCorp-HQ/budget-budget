import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { accounts, categories, transactions } from "../db/schema.ts";
import { createTestDatabase } from "../test/harness.ts";
import { createWorld, json, type World } from "../test/world.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

interface Account {
  id: string;
  name: string;
  type: string;
  onBudget: boolean;
  currency: string;
  balance: number;
  clearedBalance: number;
  closedAt: string | null;
}
interface AccountList {
  accounts: Account[];
  totals: { onBudget: number; tracking: number };
}

const list = async (w: World, query = "") =>
  json<AccountList>(await w.owner.get(`/workspaces/${w.home}/accounts${query}`));

async function create(w: World, body: Record<string, unknown>) {
  const res = await w.owner.post(`/workspaces/${w.home}/accounts`, body);
  expect(res.status).toBe(201);
  return json<Account>(res);
}

describe("creating accounts", () => {
  it("defaults on-budget by type and takes the budget's currency", async () => {
    const w = await createWorld(database);
    const checking = await create(w, { name: "Giro", type: "checking" });
    const loan = await create(w, { name: "Kredit", type: "loan" });
    const depot = await create(w, { name: "Depot", type: "investment" });
    const forced = await create(w, { name: "Sparschwein", type: "cash", onBudget: false });
    expect(checking).toMatchObject({ onBudget: true, currency: "EUR", balance: 0 });
    expect([loan.onBudget, depot.onBudget, forced.onBudget]).toEqual([false, false, false]);
    expect((await list(w)).accounts.map((a) => a.name)).toEqual([
      "Giro",
      "Kredit",
      "Depot",
      "Sparschwein",
    ]);
  });

  it("books the starting balance into the income category of an on-budget account", async () => {
    const w = await createWorld(database);
    const account = await create(w, {
      name: "Giro",
      type: "checking",
      startingBalance: { amount: 123456, date: "2026-01-01" },
    });
    expect(account).toMatchObject({ balance: 123456, clearedBalance: 123456 });
    const [income] = await database.db.select().from(categories);
    const rows = await database.db.select().from(transactions);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      accountId: account.id,
      amount: 123456,
      date: "2026-01-01",
      categoryId: income?.id,
      cleared: "cleared",
    });
  });

  it("leaves the starting balance of a tracking account uncategorized", async () => {
    const w = await createWorld(database);
    await create(w, {
      name: "Kredit",
      type: "loan",
      startingBalance: { amount: -500000, date: "2026-01-01" },
    });
    const [row] = await database.db.select().from(transactions);
    expect(row).toMatchObject({ amount: -500000, categoryId: null });
  });

  it("skips a zero starting balance and validates input", async () => {
    const w = await createWorld(database);
    await create(w, {
      name: "Leer",
      type: "cash",
      startingBalance: { amount: 0, date: "2026-01-01" },
    });
    expect(await database.db.select().from(transactions)).toHaveLength(0);
    const bad = (body: unknown) => w.owner.post(`/workspaces/${w.home}/accounts`, body);
    expect((await bad({ name: " ", type: "cash" })).status).toBe(400);
    expect((await bad({ name: "X", type: "bitcoin" })).status).toBe(400);
    expect(
      (await bad({ name: "X", type: "cash", startingBalance: { amount: 1.5, date: "2026-01-01" } }))
        .status,
    ).toBe(400);
    expect(
      (await bad({ name: "X", type: "cash", startingBalance: { amount: 1, date: "2026-02-30" } }))
        .status,
    ).toBe(400);
  });
});

describe("balances", () => {
  it("sums all and cleared transactions, and totals by on-budget / tracking", async () => {
    const w = await createWorld(database);
    const giro = await create(w, { name: "Giro", type: "checking" });
    const loan = await create(w, { name: "Kredit", type: "loan" });
    const post = (accountId: string, amount: number, cleared: boolean) =>
      w.owner.post(`/workspaces/${w.home}/transactions`, {
        accountId,
        date: "2026-03-01",
        amount,
        cleared,
      });
    await post(giro.id, 100000, true);
    await post(giro.id, -2500, false);
    await post(loan.id, -400000, true);
    const result = await list(w);
    expect(result.accounts.find((a) => a.id === giro.id)).toMatchObject({
      balance: 97500,
      clearedBalance: 100000,
    });
    expect(result.totals).toEqual({ onBudget: 97500, tracking: -400000 });
  });
});

describe("editing accounts", () => {
  it("renames and retypes, but won't flip on-budget once there are transactions", async () => {
    const w = await createWorld(database);
    const account = await create(w, { name: "Giro", type: "checking" });
    const path = `/workspaces/${w.home}/accounts/${account.id}`;
    expect(
      await json(await w.owner.patch(path, { name: " Girokonto ", type: "savings" })),
    ).toMatchObject({
      name: "Girokonto",
      type: "savings",
    });
    expect(await json(await w.owner.patch(path, { onBudget: false }))).toMatchObject({
      onBudget: false,
    });
    await w.owner.post(`/workspaces/${w.home}/transactions`, {
      accountId: account.id,
      date: "2026-03-01",
      amount: 1,
    });
    expect((await w.owner.patch(path, { onBudget: true })).status).toBe(409);
    expect((await w.owner.patch(path, { name: "Noch ein Name" })).status).toBe(200);
  });

  it("reorders, and rejects foreign or duplicate ids", async () => {
    const w = await createWorld(database);
    const a = await create(w, { name: "A", type: "checking" });
    const b = await create(w, { name: "B", type: "checking" });
    const c = await create(w, { name: "C", type: "checking" });
    const res = await w.owner.post(`/workspaces/${w.home}/accounts/reorder`, {
      ids: [c.id, a.id, b.id],
    });
    expect(res.status).toBe(200);
    expect((await list(w)).accounts.map((x) => x.name)).toEqual(["C", "A", "B"]);

    const foreign = await json<Account>(
      await w.owner.post(`/workspaces/${w.other}/accounts`, { name: "Fremd", type: "cash" }),
    );
    expect(
      (await w.owner.post(`/workspaces/${w.home}/accounts/reorder`, { ids: [a.id, foreign.id] }))
        .status,
    ).toBe(400);
    expect(
      (await w.owner.post(`/workspaces/${w.home}/accounts/reorder`, { ids: [a.id, a.id] })).status,
    ).toBe(400);
    expect((await list(w)).accounts.map((x) => x.name)).toEqual(["C", "A", "B"]);
  });

  it("reorders a subset and leaves the other accounts in place", async () => {
    const w = await createWorld(database);
    const a = await create(w, { name: "A", type: "checking" });
    await create(w, { name: "B", type: "savings" });
    const c = await create(w, { name: "C", type: "checking" });
    await create(w, { name: "D", type: "cash" });
    const e = await create(w, { name: "E", type: "checking" });
    const res = await w.owner.post(`/workspaces/${w.home}/accounts/reorder`, {
      ids: [e.id, c.id, a.id],
    });
    expect(res.status).toBe(200);
    expect((await list(w)).accounts.map((x) => x.name)).toEqual(["E", "B", "C", "D", "A"]);
  });

  it("hides closed accounts by default but still counts them", async () => {
    const w = await createWorld(database);
    const old = await create(w, {
      name: "Alt",
      type: "checking",
      startingBalance: { amount: 5000, date: "2026-01-01" },
    });
    await create(w, { name: "Neu", type: "checking" });
    const closed = await json<Account>(
      await w.owner.post(`/workspaces/${w.home}/accounts/${old.id}/close`),
    );
    expect(closed.closedAt).not.toBeNull();

    const visible = await list(w);
    expect(visible.accounts.map((a) => a.name)).toEqual(["Neu"]);
    expect(visible.totals.onBudget).toBe(5000);
    expect((await list(w, "?includeClosed=true")).accounts).toHaveLength(2);

    const reopened = await json<Account>(
      await w.owner.post(`/workspaces/${w.home}/accounts/${old.id}/reopen`),
    );
    expect(reopened.closedAt).toBeNull();
    expect((await list(w)).accounts).toHaveLength(2);
  });
});

describe("deleting accounts", () => {
  it("deletes accounts that only hold their starting balance, refuses ones with history", async () => {
    const w = await createWorld(database);
    const empty = await create(w, { name: "Leer", type: "cash" });
    const fresh = await create(w, {
      name: "Vertippt",
      type: "checking",
      startingBalance: { amount: 100, date: "2026-01-01" },
    });
    const used = await create(w, {
      name: "Benutzt",
      type: "cash",
      startingBalance: { amount: 100, date: "2026-01-01" },
    });
    await database.db
      .insert(transactions)
      .values({ accountId: used.id, date: "2026-01-02", amount: -50 });

    expect((await w.owner.delete(`/workspaces/${w.home}/accounts/${empty.id}`)).status).toBe(204);
    expect((await w.owner.delete(`/workspaces/${w.home}/accounts/${fresh.id}`)).status).toBe(204);
    expect((await w.owner.delete(`/workspaces/${w.home}/accounts/${used.id}`)).status).toBe(409);
    expect((await list(w)).accounts.map((a) => a.name)).toEqual(["Benutzt"]);
    expect(
      await database.db.select().from(transactions).where(eq(transactions.accountId, fresh.id)),
    ).toEqual([]);
    expect((await w.owner.delete(`/workspaces/${w.home}/accounts/${empty.id}`)).status).toBe(404);
  });

  it("stores the starting balance in the account's database transaction", async () => {
    // Migration 0004 relies on this to backfill `starting_balance`: same created_at as the account.
    const w = await createWorld(database);
    const account = await create(w, {
      name: "Giro",
      type: "checking",
      startingBalance: { amount: 100, date: "2026-01-01" },
    });
    const [row] = await database.db
      .select({
        startingBalance: transactions.startingBalance,
        sameTime: sql<boolean>`${transactions.createdAt} = ${accounts.createdAt}`,
      })
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .where(eq(accounts.id, account.id));
    expect(row).toEqual({ startingBalance: true, sameTime: true });
  });
});

describe("access", () => {
  it("lets viewers read but not write, and hides the budget from non-members", async () => {
    const w = await createWorld(database);
    const account = await create(w, { name: "Giro", type: "checking" });
    const base = `/workspaces/${w.home}/accounts`;

    expect((await w.viewer.get(base)).status).toBe(200);
    expect((await w.viewer.post(base, { name: "X", type: "cash" })).status).toBe(403);
    expect((await w.viewer.patch(`${base}/${account.id}`, { name: "X" })).status).toBe(403);
    expect((await w.viewer.post(`${base}/${account.id}/close`)).status).toBe(403);
    expect((await w.viewer.delete(`${base}/${account.id}`)).status).toBe(403);
    expect((await w.viewer.post(`${base}/reorder`, { ids: [account.id] })).status).toBe(403);
    expect((await w.editor.post(base, { name: "Vom Editor", type: "cash" })).status).toBe(201);

    expect((await w.outsider.get(base)).status).toBe(404);
    expect((await w.outsider.post(base, { name: "X", type: "cash" })).status).toBe(404);
    expect((await w.outsider.delete(`${base}/${account.id}`)).status).toBe(404);
  });

  it("never touches accounts of another budget through a path id", async () => {
    const w = await createWorld(database);
    const foreign = await json<Account>(
      await w.owner.post(`/workspaces/${w.other}/accounts`, { name: "Fremd", type: "cash" }),
    );
    const base = `/workspaces/${w.home}/accounts/${foreign.id}`;
    expect((await w.owner.patch(base, { name: "Gekapert" })).status).toBe(404);
    expect((await w.owner.post(`${base}/close`)).status).toBe(404);
    expect((await w.owner.delete(base)).status).toBe(404);
    expect(
      (await w.owner.patch(`/workspaces/${w.home}/accounts/not-a-uuid`, { name: "X" })).status,
    ).toBe(404);
    const stillThere = await json<AccountList>(
      await w.owner.get(`/workspaces/${w.other}/accounts`),
    );
    expect(stillThere.accounts).toMatchObject([{ name: "Fremd", closedAt: null }]);
  });
});
