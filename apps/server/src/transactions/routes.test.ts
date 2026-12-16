import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { categories, categoryGroups, payees, transactions } from "../db/schema.ts";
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
  cleared: "uncleared" | "cleared" | "reconciled";
}
interface Page {
  transactions: Tx[];
  nextCursor: string | null;
}

/** A budget with a checking account, a loan (tracking) account and two categories. */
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
  const [food, fun] = await database.db
    .insert(categories)
    .values([
      { workspaceId, groupId: group?.id, name: "Essen" },
      { workspaceId, groupId: group?.id, name: "Spaß" },
    ])
    .returning({ id: categories.id });
  const [income] = await database.db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.workspaceId, workspaceId), eq(categories.kind, "income")));
  return {
    checking: await mk("Giro", "checking"),
    loan: await mk("Kredit", "loan"),
    food: food?.id as string,
    fun: fun?.id as string,
    income: income?.id as string,
    base: `/workspaces/${workspaceId}`,
  };
}

const add = async (w: World, base: string, body: Record<string, unknown>) => {
  const res = await w.owner.post(`${base}/transactions`, {
    date: "2026-03-01",
    amount: -100,
    ...body,
  });
  expect(res.status).toBe(201);
  return json<Tx>(res);
};
const page = async (w: World, base: string, query = "") =>
  json<Page>(await w.owner.get(`${base}/transactions${query}`));

describe("creating transactions", () => {
  it("stores the entry, defaults to uncleared and uncategorized", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const created = await add(w, s.base, { accountId: s.checking, amount: -1250, memo: " Brot " });
    expect(created).toMatchObject({
      accountName: "Giro",
      date: "2026-03-01",
      amount: -1250,
      payeeId: null,
      payeeName: null,
      categoryId: null,
      memo: "Brot",
      cleared: "uncleared",
    });
  });

  it("creates the payee on the fly by name, matching existing ones case-insensitively", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const first = await add(w, s.base, { accountId: s.checking, payeeName: " REWE " });
    expect(first.payeeName).toBe("REWE");
    const second = await add(w, s.base, { accountId: s.checking, payeeName: "rewe" });
    expect(second.payeeId).toBe(first.payeeId);
    expect(await database.db.select().from(payees)).toHaveLength(1);

    const list = await json<{ payees: { id: string; name: string }[] }>(
      await w.viewer.get(`${s.base}/payees`),
    );
    expect(list.payees).toMatchObject([{ id: first.payeeId, name: "REWE" }]);
  });

  it("remembers the last category per payee", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const first = await add(w, s.base, {
      accountId: s.checking,
      payeeName: "REWE",
      categoryId: s.food,
    });
    const payeesOf = async () =>
      (
        await json<{ payees: { lastCategoryId: string | null }[] }>(
          await w.owner.get(`${s.base}/payees`),
        )
      ).payees;
    expect(await payeesOf()).toMatchObject([{ lastCategoryId: s.food }]);

    // Uncategorized entries don't erase the memory; a new category replaces it.
    await add(w, s.base, { accountId: s.checking, payeeId: first.payeeId });
    expect(await payeesOf()).toMatchObject([{ lastCategoryId: s.food }]);
    const other = await add(w, s.base, { accountId: s.checking, payeeId: first.payeeId });
    await w.owner.patch(`${s.base}/transactions/${other.id}`, { categoryId: s.fun });
    expect(await payeesOf()).toMatchObject([{ lastCategoryId: s.fun }]);
  });

  it("refuses categories on tracking accounts and entries into closed accounts", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const post = (body: Record<string, unknown>) =>
      w.owner.post(`${s.base}/transactions`, { date: "2026-03-01", amount: 1, ...body });
    const res = await post({ accountId: s.loan, categoryId: s.food });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "category_not_allowed" });
    expect((await post({ accountId: s.loan })).status).toBe(201);

    await w.owner.post(`${s.base}/accounts/${s.checking}/close`);
    expect((await post({ accountId: s.checking })).status).toBe(409);
  });

  it("validates the body", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const post = (body: Record<string, unknown>) =>
      w.owner.post(`${s.base}/transactions`, {
        accountId: s.checking,
        date: "2026-03-01",
        amount: 1,
        ...body,
      });
    expect((await post({ amount: 1.5 })).status).toBe(400);
    expect((await post({ amount: "12" })).status).toBe(400);
    expect((await post({ date: "01.03.2026" })).status).toBe(400);
    expect((await post({ payeeName: "  " })).status).toBe(400);
    expect((await post({ payeeId: crypto.randomUUID(), payeeName: "X" })).status).toBe(400);
  });
});

describe("client-generated ids (offline queue, ADR 0030)", () => {
  const id = "8f2c1e0a-4b6d-4c7e-9a3b-5d1f0e2a7c91";
  const count = async () =>
    (await database.db.select({ id: transactions.id }).from(transactions)).length;

  it("creates with the given id and returns the same transaction on a replay", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const body = {
      id,
      accountId: s.checking,
      date: "2026-03-01",
      amount: -450,
      payeeName: "Bäcker",
    };
    const first = await w.owner.post(`${s.base}/transactions`, body);
    expect(first.status).toBe(201);
    const created = await json<Tx>(first);
    expect(created.id).toBe(id);

    const again = await w.owner.post(`${s.base}/transactions`, body);
    expect(again.status).toBe(200);
    expect(await json<Tx>(again)).toEqual(created);
    expect(await count()).toBe(1);
    expect((await page(w, s.base)).transactions).toHaveLength(1);
  });

  it("does not apply a replay's changed content: the stored transaction wins", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    await w.owner.post(`${s.base}/transactions`, {
      id,
      accountId: s.checking,
      date: "2026-03-01",
      amount: -450,
    });
    const again = await json<Tx>(
      await w.owner.post(`${s.base}/transactions`, {
        id,
        accountId: s.checking,
        date: "2026-03-02",
        amount: -999,
      }),
    );
    expect(again.amount).toBe(-450);
    expect(await count()).toBe(1);
  });

  it("rejects an id that belongs to a transaction of another budget", async () => {
    const w = await createWorld(database);
    const home = await setup(w);
    const other = await setup(w, w.other);
    await w.owner.post(`${home.base}/transactions`, {
      id,
      accountId: home.checking,
      date: "2026-03-01",
      amount: -1,
    });

    const res = await w.owner.post(`${other.base}/transactions`, {
      id,
      accountId: other.checking,
      date: "2026-03-01",
      amount: -1,
    });
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ error: "id_conflict" });
    expect(await count()).toBe(1);
    expect((await page(w, other.base)).transactions).toHaveLength(0);
  });

  it("uses the id for the posted half of a transfer and replays it without a third row", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const savings = (
      await json<{ id: string }>(
        await w.owner.post(`${s.base}/accounts`, { name: "Tagesgeld", type: "savings" }),
      )
    ).id;
    const body = {
      id,
      accountId: s.checking,
      transferAccountId: savings,
      date: "2026-03-01",
      amount: -2000,
    };
    const first = await w.owner.post(`${s.base}/transactions`, body);
    expect(first.status).toBe(201);
    const created = await json<Tx & { isTransfer: boolean; transferAccountId: string }>(first);
    expect(created.id).toBe(id);
    expect(created.isTransfer).toBe(true);
    expect(created.transferAccountId).toBe(savings);

    const again = await w.owner.post(`${s.base}/transactions`, body);
    expect(again.status).toBe(200);
    expect((await json<Tx>(again)).id).toBe(id);
    expect(await count()).toBe(2);
  });

  it("still validates a new id's request, and a rejected one can be retried after fixing", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const bad = await w.owner.post(`${s.base}/transactions`, {
      id,
      accountId: s.checking,
      categoryId: "11111111-1111-4111-8111-111111111111",
      date: "2026-03-01",
      amount: -1,
    });
    expect(bad.status).toBe(400);
    expect(await count()).toBe(0);
    const fixed = await w.owner.post(`${s.base}/transactions`, {
      id,
      accountId: s.checking,
      categoryId: s.food,
      date: "2026-03-01",
      amount: -1,
    });
    expect(fixed.status).toBe(201);
    expect(
      (
        await w.owner.post(`${s.base}/transactions`, {
          id: "nope",
          accountId: s.checking,
          date: "2026-03-01",
          amount: 1,
        })
      ).status,
    ).toBe(400);
  });

  it("creates two transactions at once with the same id only once", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const body = { id, accountId: s.checking, date: "2026-03-01", amount: -450 };
    const results = await Promise.all([
      w.owner.post(`${s.base}/transactions`, body),
      w.owner.post(`${s.base}/transactions`, body),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(await count()).toBe(1);
  });

  it("creates without an id as before, with a server-generated one", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const a = await add(w, s.base, { accountId: s.checking });
    const b = await add(w, s.base, { accountId: s.checking });
    expect(a.id).not.toBe(b.id);
    expect(await count()).toBe(2);
  });
});

describe("cross-budget isolation", () => {
  it("rejects account, category and payee ids from another budget", async () => {
    const w = await createWorld(database);
    const mine = await setup(w);
    const foreign = await setup(w, w.other);
    const foreignTx = await add(w, foreign.base, {
      accountId: foreign.checking,
      payeeName: "Fremd",
      categoryId: foreign.food,
    });
    const payload = { date: "2026-03-01", amount: 1 };
    const post = (body: Record<string, unknown>) =>
      w.owner.post(`${mine.base}/transactions`, { ...payload, ...body });

    expect(await (await post({ accountId: foreign.checking })).json()).toEqual({
      error: "invalid_reference",
      field: "accountId",
    });
    expect(
      await (await post({ accountId: mine.checking, categoryId: foreign.food })).json(),
    ).toEqual({
      error: "invalid_reference",
      field: "categoryId",
    });
    expect(
      await (await post({ accountId: mine.checking, payeeId: foreignTx.payeeId })).json(),
    ).toEqual({ error: "invalid_reference", field: "payeeId" });
    // The foreign income category is a category like any other.
    expect((await post({ accountId: mine.checking, categoryId: foreign.income })).status).toBe(400);

    const own = await add(w, mine.base, { accountId: mine.checking });
    const patch = (body: Record<string, unknown>) =>
      w.owner.patch(`${mine.base}/transactions/${own.id}`, body);
    expect((await patch({ accountId: foreign.checking })).status).toBe(400);
    expect((await patch({ categoryId: foreign.food })).status).toBe(400);
    expect((await patch({ payeeId: foreignTx.payeeId })).status).toBe(400);
    expect(await page(w, mine.base)).toMatchObject({
      transactions: [{ id: own.id, categoryId: null }],
    });
  });

  it("answers 404 for transactions of another budget and filters by foreign accounts to nothing", async () => {
    const w = await createWorld(database);
    const mine = await setup(w);
    const foreign = await setup(w, w.other);
    const foreignTx = await add(w, foreign.base, { accountId: foreign.checking });

    expect(
      (await w.owner.patch(`${mine.base}/transactions/${foreignTx.id}`, { amount: 5 })).status,
    ).toBe(404);
    expect((await w.owner.delete(`${mine.base}/transactions/${foreignTx.id}`)).status).toBe(404);
    expect((await w.owner.delete(`${mine.base}/transactions/nope`)).status).toBe(404);
    expect((await page(w, mine.base, `?accountId=${foreign.checking}`)).transactions).toEqual([]);
    expect((await page(w, foreign.base)).transactions).toHaveLength(1);
    // Each budget's payee list only has its own payees.
    await add(w, mine.base, { accountId: mine.checking, payeeName: "Mein" });
    const names = async (base: string) =>
      (await json<{ payees: { name: string }[] }>(await w.owner.get(`${base}/payees`))).payees.map(
        (p) => p.name,
      );
    expect(await names(mine.base)).toEqual(["Mein"]);
    expect(await names(foreign.base)).toEqual([]);
  });
});

describe("editing and deleting", () => {
  it("updates fields partially, toggles cleared and moves between accounts", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const created = await add(w, s.base, { accountId: s.checking, memo: "alt" });
    const path = `${s.base}/transactions/${created.id}`;

    expect(await json(await w.owner.patch(path, { cleared: true }))).toMatchObject({
      cleared: "cleared",
      memo: "alt",
    });
    expect(
      await json(
        await w.owner.patch(path, {
          amount: -999,
          date: "2026-04-02",
          memo: "",
          payeeName: "Edeka",
          categoryId: s.food,
        }),
      ),
    ).toMatchObject({
      amount: -999,
      date: "2026-04-02",
      memo: "",
      payeeName: "Edeka",
      categoryId: s.food,
    });
    expect(
      await json(await w.owner.patch(path, { payeeId: null, categoryId: null, cleared: false })),
    ).toMatchObject({
      payeeId: null,
      categoryId: null,
      cleared: "uncleared",
    });
    // Moving onto a tracking account needs the category gone.
    expect(await json(await w.owner.patch(path, { accountId: s.loan }))).toMatchObject({
      accountName: "Kredit",
    });
    expect((await w.owner.patch(path, { categoryId: s.food })).status).toBe(400);
  });

  it("keeps reconciled transactions reconciled unless unlocked", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const created = await add(w, s.base, { accountId: s.checking });
    await database.client.query("update transactions set cleared = 'reconciled'");
    const path = `${s.base}/transactions/${created.id}`;
    expect((await w.owner.patch(path, { cleared: false })).status).toBe(409);
    const res = await w.owner.patch(path, { cleared: false, unlockReconciled: true });
    expect(await json(res)).toMatchObject({ cleared: "uncleared" });
  });

  it("deletes", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const created = await add(w, s.base, { accountId: s.checking });
    expect((await w.owner.delete(`${s.base}/transactions/${created.id}`)).status).toBe(204);
    expect((await page(w, s.base)).transactions).toEqual([]);
    expect((await w.owner.delete(`${s.base}/transactions/${created.id}`)).status).toBe(404);
  });
});

describe("listing", () => {
  it("lists newest first across accounts, with filters", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    await add(w, s.base, {
      accountId: s.checking,
      date: "2026-03-01",
      payeeName: "REWE",
      categoryId: s.food,
    });
    await add(w, s.base, { accountId: s.checking, date: "2026-03-05", memo: "Geschenk 100%" });
    await add(w, s.base, { accountId: s.loan, date: "2026-03-03", payeeName: "Bank" });
    await add(w, s.base, { accountId: s.checking, date: "2026-03-05", payeeName: "Edeka" });

    const all = await page(w, s.base);
    expect(all.transactions.map((t) => [t.date, t.payeeName ?? t.memo])).toEqual([
      ["2026-03-05", "Edeka"], // same day: entered last, shown first
      ["2026-03-05", "Geschenk 100%"],
      ["2026-03-03", "Bank"],
      ["2026-03-01", "REWE"],
    ]);
    expect((await page(w, s.base, `?accountId=${s.loan}`)).transactions).toHaveLength(1);
    // "To review": on-budget and uncategorized only (the tracking account's rows don't count).
    expect(
      (await page(w, s.base, "?review=true")).transactions.map((t) => t.payeeName ?? t.memo),
    ).toEqual(["Edeka", "Geschenk 100%"]);
    expect((await page(w, s.base, "?q=rew")).transactions.map((t) => t.payeeName)).toEqual([
      "REWE",
    ]);
    expect((await page(w, s.base, "?q=100%25")).transactions).toHaveLength(1);
    expect((await page(w, s.base, "?q=%25")).transactions).toHaveLength(1); // literal %
    expect((await page(w, s.base, "?limit=0")).transactions).toBeUndefined();
  });

  it("pages with a cursor without skipping or repeating rows", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    for (let i = 0; i < 7; i++) {
      await add(w, s.base, {
        accountId: s.checking,
        date: `2026-03-0${1 + (i % 3)}`,
        memo: `#${i}`,
      });
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const result: Page = await page(w, s.base, `?limit=3${cursor ? `&cursor=${cursor}` : ""}`);
      seen.push(...result.transactions.map((t) => t.memo));
      cursor = result.nextCursor;
      pages++;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toEqual(["#5", "#2", "#4", "#1", "#6", "#3", "#0"]);
    expect((await w.owner.get(`${s.base}/transactions?cursor=garbage`)).status).toBe(400);
  });

  it("counts uncategorized on-budget transactions", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const count = async () =>
      (await json<{ count: number }>(await w.viewer.get(`${s.base}/transactions/review-count`)))
        .count;
    expect(await count()).toBe(0);
    const a = await add(w, s.base, { accountId: s.checking });
    await add(w, s.base, { accountId: s.checking, categoryId: s.food });
    await add(w, s.base, { accountId: s.loan });
    expect(await count()).toBe(1);
    await w.owner.patch(`${s.base}/transactions/${a.id}`, { categoryId: s.fun });
    expect(await count()).toBe(0);
  });

  it("limits the review count to one account on request", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const other = (
      await json<{ id: string }>(
        await w.owner.post(`${s.base}/accounts`, { name: "Spar", type: "savings" }),
      )
    ).id;
    await add(w, s.base, { accountId: s.checking });
    await add(w, s.base, { accountId: other });
    await add(w, s.base, { accountId: other });
    const count = async (accountId?: string) =>
      (
        await json<{ count: number }>(
          await w.owner.get(
            `${s.base}/transactions/review-count${accountId ? `?accountId=${accountId}` : ""}`,
          ),
        )
      ).count;
    expect(await count()).toBe(3);
    expect(await count(s.checking)).toBe(1);
    expect(await count(other)).toBe(2);
  });
});

describe("access", () => {
  it("lets viewers read but not write; non-members get 404", async () => {
    const w = await createWorld(database);
    const s = await setup(w);
    const created = await add(w, s.base, { accountId: s.checking });
    const body = { accountId: s.checking, date: "2026-03-01", amount: 1 };

    for (const path of ["/transactions", "/payees", "/transactions/review-count"]) {
      expect((await w.viewer.get(`${s.base}${path}`)).status).toBe(200);
      expect((await w.outsider.get(`${s.base}${path}`)).status).toBe(404);
    }
    expect((await w.viewer.post(`${s.base}/transactions`, body)).status).toBe(403);
    expect(
      (await w.viewer.patch(`${s.base}/transactions/${created.id}`, { amount: 2 })).status,
    ).toBe(403);
    expect((await w.viewer.delete(`${s.base}/transactions/${created.id}`)).status).toBe(403);
    expect((await w.outsider.post(`${s.base}/transactions`, body)).status).toBe(404);
    expect((await w.outsider.delete(`${s.base}/transactions/${created.id}`)).status).toBe(404);
    expect((await w.editor.post(`${s.base}/transactions`, body)).status).toBe(201);
  });
});
