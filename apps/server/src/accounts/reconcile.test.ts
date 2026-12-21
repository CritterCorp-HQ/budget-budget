import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { categories, transactions } from "../db/schema.ts";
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
  cleared: "uncleared" | "cleared" | "reconciled";
  amount: number;
  categoryId: string | null;
  memo: string;
  date: string;
}

async function setup(w: World) {
  const base = `/workspaces/${w.home}`;
  const mk = async (name: string, type: string) =>
    (await json<{ id: string }>(await w.owner.post(`${base}/accounts`, { name, type }))).id;
  const checking = await mk("Giro", "checking");
  const savings = await mk("Spar", "savings");
  const loan = await mk("Kredit", "loan");
  const [income] = await database.db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.workspaceId, w.home), eq(categories.kind, "income")));
  const add = async (accountId: string, body: Record<string, unknown> = {}) => {
    const res = await w.owner.post(`${base}/transactions`, {
      accountId,
      date: "2026-03-01",
      amount: -100,
      cleared: true,
      ...body,
    });
    expect(res.status).toBe(201);
    return json<Tx>(res);
  };
  const reconcile = (accountId: string, body: Record<string, unknown>, who = w.owner) =>
    who.post(`${base}/accounts/${accountId}/reconcile`, body);
  const rows = (accountId: string) =>
    database.db.select().from(transactions).where(eq(transactions.accountId, accountId));
  const get = async (id: string) =>
    (await database.db.select().from(transactions).where(eq(transactions.id, id)))[0];
  return { base, checking, savings, loan, income: income?.id, add, reconcile, rows, get };
}

describe("reconciling", () => {
  it("turns cleared into reconciled, leaves uncleared alone and remembers the moment", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const a = await s.add(s.checking, { amount: 1000 });
    const b = await s.add(s.checking, { amount: -300, date: "2999-01-01" });
    const open = await s.add(s.checking, { amount: -50, cleared: false });

    const res = await s.reconcile(s.checking, { balance: 700 });
    expect(res.status).toBe(200);
    const body = await json<{ reconciled: number; adjustment: unknown; balance: number }>(res);
    expect(body).toMatchObject({ reconciled: 2, adjustment: null, balance: 700 });
    expect((await s.get(a.id))?.cleared).toBe("reconciled");
    expect((await s.get(b.id))?.cleared).toBe("reconciled"); // future-dated included
    expect((await s.get(open.id))?.cleared).toBe("uncleared");

    const list = await json<{
      accounts: { id: string; lastReconciledAt: string | null; lastReconciledBalance: number }[];
    }>(await w.viewer.get(`${s.base}/accounts`));
    const account = list.accounts.find((x) => x.id === s.checking);
    expect(account?.lastReconciledAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(account?.lastReconciledBalance).toBe(700);
    expect(list.accounts.find((x) => x.id === s.savings)?.lastReconciledAt).toBeNull();
  });

  it("counts the bank's pending entries towards the balance the bank shows", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    await s.add(s.checking, { amount: 1000 });
    const pending = await s.add(s.checking, { amount: -35, cleared: false });
    await database.db
      .update(transactions)
      .set({ pending: true })
      .where(eq(transactions.id, pending.id));
    // A manually entered, not yet cleared row is not part of what the bank shows.
    await s.add(s.checking, { amount: -7, cleared: false });

    const mismatch = await s.reconcile(s.checking, { balance: 1000 });
    expect(mismatch.status).toBe(409);
    expect(await mismatch.json()).toEqual({
      error: "balance_mismatch",
      clearedBalance: 1000,
      difference: 35,
    });

    const res = await s.reconcile(s.checking, { balance: 965 });
    expect(res.status).toBe(200);
    expect(await json<{ adjustment: unknown; balance: number }>(res)).toMatchObject({
      adjustment: null,
      balance: 1000,
    });
    expect((await s.get(pending.id))?.cleared).toBe("uncleared");
    expect(await s.rows(s.checking)).toHaveLength(3);
  });

  it("answers 409 balance_mismatch without adjust and changes nothing", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const a = await s.add(s.checking, { amount: 1000 });
    const res = await s.reconcile(s.checking, { balance: 1200 });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "balance_mismatch",
      clearedBalance: 1000,
      difference: 200,
    });
    expect((await s.get(a.id))?.cleared).toBe("cleared");
    expect(await s.rows(s.checking)).toHaveLength(1);
  });

  it("books the difference as income in an on-budget account and reconciles it too", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    await s.add(s.checking, { amount: 1000 });
    const res = await s.reconcile(s.checking, { balance: 800, adjust: true, memo: "Abgleich" });
    expect(res.status).toBe(200);
    const body = await json<{ reconciled: number; adjustment: Tx }>(res);
    expect(body.reconciled).toBe(2);
    expect(body.adjustment).toMatchObject({ amount: -200, memo: "Abgleich", categoryId: s.income });
    const rows = await s.rows(s.checking);
    expect(rows.map((r) => r.cleared)).toEqual(["reconciled", "reconciled"]);
    expect(rows.find((r) => r.amount === -200)?.approved).toBe(true);
  });

  it("leaves the adjustment uncategorized in a tracking account", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const res = await s.reconcile(s.loan, { balance: -5000, adjust: true });
    expect(res.status).toBe(200);
    const body = await json<{ adjustment: Tx }>(res);
    expect(body.adjustment).toMatchObject({ amount: -5000, categoryId: null });
    expect(body.adjustment.memo).toBe("Reconciliation adjustment");
  });

  it("ignores adjust when the balance matches", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    await s.add(s.checking, { amount: 1000 });
    const body = await json<{ adjustment: unknown }>(
      await s.reconcile(s.checking, { balance: 1000, adjust: true }),
    );
    expect(body.adjustment).toBeNull();
    expect(await s.rows(s.checking)).toHaveLength(1);
  });

  it("refuses closed accounts, foreign ids, viewers and bad input", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    await w.owner.post(`${s.base}/accounts/${s.savings}/close`, {});
    const closed = await s.reconcile(s.savings, { balance: 0 });
    expect(closed.status).toBe(409);
    expect(await closed.json()).toEqual({ error: "account_closed" });

    expect((await s.reconcile(s.checking, { balance: 0 }, w.viewer)).status).toBe(403);
    expect((await s.reconcile(s.checking, { balance: 0 }, w.outsider)).status).toBe(404);
    const foreign = await w.owner.post(`/workspaces/${w.other}/accounts/${s.checking}/reconcile`, {
      balance: 0,
    });
    expect(foreign.status).toBe(404);
    expect((await s.reconcile("nope", { balance: 0 })).status).toBe(404);
    expect((await s.reconcile(s.checking, { balance: 1.5 })).status).toBe(400);
  });
});

describe("protection of reconciled transactions", () => {
  async function reconciled(w: World) {
    const s = await setup(w);
    const tx = await s.add(s.checking, { amount: -500, categoryId: s.income });
    await s.reconcile(s.checking, { balance: -500 });
    const patch = (body: Record<string, unknown>, id = tx.id) =>
      w.owner.patch(`${s.base}/transactions/${id}`, body);
    return { ...s, tx, patch };
  }

  it("refuses amount, date and account changes without unlock", async () => {
    const w = await createWorld(database);
    const s = await reconciled(w);
    for (const body of [{ amount: -600 }, { date: "2026-03-02" }, { accountId: s.savings }]) {
      const res = await s.patch(body);
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: "reconciled" });
    }
    expect((await s.get(s.tx.id))?.amount).toBe(-500);
  });

  it("allows them with unlockReconciled and keeps the state", async () => {
    const w = await createWorld(database);
    const s = await reconciled(w);
    const res = await s.patch({ amount: -600, date: "2026-03-02", unlockReconciled: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ amount: -600, date: "2026-03-02" });
    expect((await s.get(s.tx.id))?.cleared).toBe("reconciled");
  });

  it("allows payee, category and memo edits, and ignores unchanged values", async () => {
    const w = await createWorld(database);
    const s = await reconciled(w);
    const res = await s.patch({
      amount: -500,
      date: "2026-03-01",
      cleared: true,
      memo: "neu",
      payeeName: "REWE",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      memo: "neu",
      payeeName: "REWE",
      cleared: "reconciled",
    });
  });

  it("needs the unlock to un-clear, then sets the requested state", async () => {
    const w = await createWorld(database);
    const s = await reconciled(w);
    expect((await s.patch({ cleared: false })).status).toBe(409);
    expect((await s.patch({ cleared: "uncleared" })).status).toBe(409);
    expect((await s.patch({ cleared: "cleared" })).status).toBe(409);
    const res = await s.patch({ cleared: "uncleared", unlockReconciled: true });
    expect(await res.json()).toMatchObject({ cleared: "uncleared" });
    const again = await s.patch({ cleared: true });
    expect(await again.json()).toMatchObject({ cleared: "cleared" });
  });

  it("needs the unlock to delete", async () => {
    const w = await createWorld(database);
    const s = await reconciled(w);
    const url = `${s.base}/transactions/${s.tx.id}`;
    const refused = await w.owner.delete(url);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "reconciled" });
    expect((await w.owner.delete(`${url}?unlockReconciled=true`)).status).toBe(204);
    expect(await s.get(s.tx.id)).toBeUndefined();
  });

  it("protects a transfer against edits and deletes via its reconciled other half", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const half = await s.add(s.checking, { amount: -500, transferAccountId: s.savings });
    const [other] = (await s.rows(s.savings)).filter((r) => r.amount === 500);
    if (!other) throw new Error("no counterpart");
    await s.reconcile(s.savings, { balance: 0 }); // counterpart is uncleared: nothing to do
    expect((await s.get(other.id))?.cleared).toBe("uncleared");
    await database.db
      .update(transactions)
      .set({ cleared: "reconciled" })
      .where(eq(transactions.id, other.id));

    const url = `${s.base}/transactions/${half.id}`;
    // Mirrored amount/date would change the reconciled half.
    expect((await w.owner.patch(url, { amount: -700 })).status).toBe(409);
    expect((await w.owner.patch(url, { date: "2026-03-05" })).status).toBe(409);
    expect((await w.owner.patch(url, { transferAccountId: null })).status).toBe(409);
    expect((await w.owner.delete(url)).status).toBe(409);
    // Memo stays free.
    expect((await w.owner.patch(url, { memo: "x" })).status).toBe(200);

    const ok = await w.owner.patch(url, { amount: -700, unlockReconciled: true });
    expect(ok.status).toBe(200);
    expect((await s.get(other.id))?.amount).toBe(700);
    expect((await w.owner.delete(`${url}?unlockReconciled=true`)).status).toBe(204);
    expect(await s.get(other.id)).toBeUndefined();
  });

  it("doesn't link a new transfer to a reconciled transaction of the other account", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const old = await s.add(s.savings, { amount: 500 });
    await s.reconcile(s.savings, { balance: 500 });
    await s.add(s.checking, { amount: -500, transferAccountId: s.savings });
    expect((await s.get(old.id))?.transferTransactionId).toBeNull();
    expect(await s.rows(s.savings)).toHaveLength(2);
  });
});
