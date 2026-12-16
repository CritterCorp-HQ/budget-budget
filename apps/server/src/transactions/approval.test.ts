import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  bankAccounts,
  bankConnections,
  bankProviderCredentials,
  categories,
  categoryGroups,
  ignoredImports,
  transactions,
} from "../db/schema.ts";
import { localToday } from "../lib/clock.ts";
import { createTestDatabase } from "../test/harness.ts";
import { createWorld, json, type World } from "../test/world.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

interface Row {
  id: string;
  approved: boolean;
  imported: boolean;
}
interface Account {
  id: string;
  clearedBalance: number;
  bank: { balance: number; balanceAt: string | null; difference: number } | null;
}

async function account(w: World, workspaceId: string, type: string) {
  const res = await w.owner.post(`/workspaces/${workspaceId}/accounts`, { name: type, type });
  return (await json<{ id: string }>(res)).id;
}

/** Inserts what the importer writes: an unapproved, cleared row with an import id. */
async function importRow(accountId: string, importId: string, extra: { categoryId?: string } = {}) {
  const [row] = await database.db
    .insert(transactions)
    .values({
      accountId,
      date: "2026-03-01",
      amount: -500,
      cleared: "cleared",
      importId,
      approved: false,
      ...extra,
    })
    .returning({ id: transactions.id });
  return row?.id as string;
}

async function foodCategory(workspaceId: string) {
  const [group] = await database.db
    .insert(categoryGroups)
    .values({ workspaceId, name: "Alltag" })
    .returning({ id: categoryGroups.id });
  const [row] = await database.db
    .insert(categories)
    .values({ workspaceId, groupId: group?.id, name: "Essen" })
    .returning({ id: categories.id });
  return row?.id as string;
}

const reviewCount = async (w: World) =>
  (
    await json<{ count: number }>(
      await w.owner.get(`/workspaces/${w.home}/transactions/review-count`),
    )
  ).count;

describe("review", () => {
  it("counts unapproved rows even when categorized, but not tracking accounts", async () => {
    const w = await createWorld(database);
    const checking = await account(w, w.home, "checking");
    const loan = await account(w, w.home, "loan");
    const food = await foodCategory(w.home);
    const uncategorized = await importRow(checking, "a");
    await importRow(checking, "b", { categoryId: food });
    await importRow(loan, "c");
    expect(await reviewCount(w)).toBe(2);

    const list = await json<{ transactions: Row[] }>(
      await w.owner.get(`/workspaces/${w.home}/transactions?review=true`),
    );
    expect(list.transactions).toHaveLength(2);
    expect(list.transactions.every((t) => !t.approved && t.imported)).toBe(true);

    // Hand-entered rows are approved and not imported.
    const manual = await json<Row>(
      await w.owner.post(`/workspaces/${w.home}/transactions`, {
        accountId: checking,
        date: "2026-03-02",
        amount: -1,
        categoryId: food,
      }),
    );
    expect(manual).toMatchObject({ approved: true, imported: false });
    expect(await reviewCount(w)).toBe(2);

    // Categorizing an unapproved row is an edit: it is approved as well.
    await w.owner.patch(`/workspaces/${w.home}/transactions/${uncategorized}`, {
      categoryId: food,
    });
    expect(await reviewCount(w)).toBe(1);
  });

  it("approves on any PATCH", async () => {
    const w = await createWorld(database);
    const checking = await account(w, w.home, "checking");
    const id = await importRow(checking, "a");
    const patched = await json<Row>(
      await w.owner.patch(`/workspaces/${w.home}/transactions/${id}`, { memo: "geprüft" }),
    );
    expect(patched.approved).toBe(true);
    expect(await reviewCount(w)).toBe(1); // approved, but still uncategorized
  });

  it("approves in bulk, within the budget only", async () => {
    const w = await createWorld(database);
    const checking = await account(w, w.home, "checking");
    const foreign = await account(w, w.other, "checking");
    const food = await foodCategory(w.home);
    const a = await importRow(checking, "a", { categoryId: food });
    const b = await importRow(checking, "b", { categoryId: food });
    const foreignId = await importRow(foreign, "x");
    const url = `/workspaces/${w.home}/transactions/approve`;

    expect((await w.owner.post(url, { ids: [a, foreignId] })).status).toBe(400);
    expect((await w.owner.post(url, { ids: [] })).status).toBe(400);
    expect((await w.owner.post(url, { ids: ["nope"] })).status).toBe(400);
    expect((await w.viewer.post(url, { ids: [a] })).status).toBe(403);
    expect(await reviewCount(w)).toBe(2); // the rejected requests approved nothing
    const [foreignRow] = await database.db
      .select({ approved: transactions.approved })
      .from(transactions)
      .where(eq(transactions.id, foreignId));
    expect(foreignRow?.approved).toBe(false);

    const ok = await w.owner.post(url, { ids: [a, b, a] });
    expect(ok.status).toBe(200);
    expect(await json(ok)).toEqual({ approved: 2 });
    expect(await reviewCount(w)).toBe(0);
  });

  it("remembers the deletion of an imported row", async () => {
    const w = await createWorld(database);
    const checking = await account(w, w.home, "checking");
    const imported = await importRow(checking, "bank-1");
    const manual = (
      await json<Row>(
        await w.owner.post(`/workspaces/${w.home}/transactions`, {
          accountId: checking,
          date: "2026-03-02",
          amount: -1,
        }),
      )
    ).id;
    expect((await w.owner.delete(`/workspaces/${w.home}/transactions/${imported}`)).status).toBe(
      204,
    );
    expect((await w.owner.delete(`/workspaces/${w.home}/transactions/${manual}`)).status).toBe(204);
    const ignored = await database.db.select().from(ignoredImports);
    expect(ignored).toMatchObject([{ accountId: checking, importId: "bank-1" }]);
  });
});

describe("bank balance", () => {
  async function connect(w: World, accountId: string, balance: number | null) {
    const [credentials] = await database.db
      .insert(bankProviderCredentials)
      .values({ workspaceId: w.home, applicationId: "app", privateKeySealed: "sealed" })
      .onConflictDoNothing()
      .returning({ id: bankProviderCredentials.id });
    const [connection] = await database.db
      .insert(bankConnections)
      .values({
        workspaceId: w.home,
        credentialsId: credentials?.id as string,
        aspspName: "Bank",
        aspspCountry: "DE",
      })
      .returning({ id: bankConnections.id });
    await database.db.insert(bankAccounts).values({
      connectionId: connection?.id as string,
      remoteUid: "uid",
      accountId,
      bankBalance: balance,
      bankBalanceAt: balance === null ? null : new Date("2026-03-05T10:00:00Z"),
    });
  }
  const get = async (w: World, id: string) =>
    (
      await json<{ accounts: Account[] }>(await w.owner.get(`/workspaces/${w.home}/accounts`))
    ).accounts.find((a) => a.id === id) as Account;
  const adjust = (w: World, id: string, body: Record<string, unknown> = {}) =>
    w.owner.post(`/workspaces/${w.home}/accounts/${id}/balance-adjustment`, body);

  it("is null without a bank balance, and nothing can be adjusted then", async () => {
    const w = await createWorld(database);
    const manual = await account(w, w.home, "checking");
    expect((await get(w, manual)).bank).toBeNull();
    expect((await adjust(w, manual)).status).toBe(409);
  });

  it("compares with the cleared balance and books the difference into Ready to Assign", async () => {
    const w = await createWorld(database);
    const id = await account(w, w.home, "checking");
    await connect(w, id, 10_000);
    await importRow(id, "a"); // -500, cleared
    // Entered by hand, not yet at the bank: uncleared, so not part of the comparison.
    await w.owner.post(`/workspaces/${w.home}/transactions`, {
      accountId: id,
      date: "2026-03-02",
      amount: -300,
    });
    const before = await get(w, id);
    expect(before.clearedBalance).toBe(-500);
    expect(before.bank).toEqual({
      balance: 10_000,
      balanceAt: "2026-03-05T10:00:00.000Z",
      difference: 10_500,
    });

    const res = await adjust(w, id, { memo: "Saldo-Korrektur" });
    expect(res.status).toBe(201);
    expect((await json<Account>(res)).bank?.difference).toBe(0);
    const [income] = await database.db
      .select({ id: categories.id })
      .from(categories)
      .where(and(eq(categories.workspaceId, w.home), eq(categories.kind, "income")));
    const [adjustment] = await database.db
      .select()
      .from(transactions)
      .where(and(eq(transactions.accountId, id), eq(transactions.amount, 10_500)));
    expect(adjustment).toMatchObject({
      cleared: "cleared",
      approved: true,
      categoryId: income?.id,
      memo: "Saldo-Korrektur",
      importId: null,
    });
    expect((await adjust(w, id)).status).toBe(409); // nothing left to adjust
  });

  it("leaves the adjustment of a tracking account uncategorized, with a default memo", async () => {
    const w = await createWorld(database);
    const id = await account(w, w.home, "loan");
    await connect(w, id, -20_000);
    expect((await get(w, id)).bank?.difference).toBe(-20_000);
    expect((await adjust(w, id)).status).toBe(201);
    const [row] = await database.db
      .select()
      .from(transactions)
      .where(eq(transactions.accountId, id));
    expect(row).toMatchObject({ amount: -20_000, categoryId: null, memo: "Balance adjustment" });
    expect(row?.date).toBe(localToday());
  });

  it("is limited to editors and the budget's own accounts", async () => {
    const w = await createWorld(database);
    const id = await account(w, w.home, "checking");
    const foreign = await account(w, w.other, "checking");
    await connect(w, id, 100);
    expect(
      (await w.viewer.post(`/workspaces/${w.home}/accounts/${id}/balance-adjustment`)).status,
    ).toBe(403);
    expect((await adjust(w, foreign)).status).toBe(404);
  });
});
