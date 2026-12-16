import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  categories,
  categoryGroups,
  payees,
  transactionSplits,
  transactions,
} from "../db/schema.ts";
import type { Transaction } from "../integrations/enable-banking/types.ts";
import { createTestDatabase } from "../test/harness.ts";
import { createWorld, json, type World } from "../test/world.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

const bank = (name: string | null, text: string): Transaction => ({
  entry_reference: `${name}-${text}`,
  transaction_amount: { currency: "EUR", amount: "12.34" },
  credit_debit_indicator: "DBIT",
  status: "BOOK",
  booking_date: "2026-03-01",
  ...(name && { creditor: { name } }),
  remittance_information: [text],
});

interface Result {
  matched: number;
  changed: number;
  transactions: {
    id: string;
    accountName: string;
    before: { payeeName: string | null; categoryName: string | null };
    after: { payeeName: string | null; categoryName: string | null };
  }[];
}

async function setup() {
  const w = await createWorld(database);
  const account = async (name: string, type = "checking", onBudget = true) =>
    (
      await json<{ id: string }>(
        await w.owner.post(`/workspaces/${w.home}/accounts`, { name, type, onBudget }),
      )
    ).id;
  const giro = await account("Giro");
  const [group] = await database.db
    .insert(categoryGroups)
    .values({ workspaceId: w.home, name: "Alltag" })
    .returning({ id: categoryGroups.id });
  const cat = async (name: string) =>
    (
      await database.db
        .insert(categories)
        .values({ workspaceId: w.home, groupId: group?.id, name })
        .returning({ id: categories.id })
    )[0]?.id as string;
  return { w, giro, food: await cat("Essen"), fun: await cat("Spaß"), account };
}

let counter = 0;
async function importedRow(
  accountId: string,
  raw: Transaction | null,
  extra: Partial<typeof transactions.$inferInsert> = {},
) {
  const [row] = await database.db
    .insert(transactions)
    .values({
      accountId,
      date: "2026-03-01",
      amount: -1234,
      cleared: "cleared",
      approved: false,
      ...(raw && { importId: `i${counter++}`, importData: raw }),
      ...extra,
    })
    .returning({ id: transactions.id });
  return row?.id as string;
}
const rowOf = async (id: string) =>
  (await database.db.select().from(transactions).where(eq(transactions.id, id)))[0];

const rules = (w: World) => `/workspaces/${w.home}/rules`;
async function rule(w: World, body: Record<string, unknown>) {
  const res = await w.owner.post(rules(w), body);
  expect(res.status).toBe(201);
  return (await json<{ id: string }>(res)).id;
}
const applyTo = (w: World, path: string, body: Record<string, unknown>, who = w.owner) =>
  who.post(`${rules(w)}${path}`, body);

describe("applying rules to existing transactions", () => {
  it("dry runs change nothing, applying sets payee and category but not approval", async () => {
    const { w, giro, food } = await setup();
    const id = await importedRow(giro, bank("REWE SAGT DANKE", "Einkauf"));
    const ruleId = await rule(w, {
      field: "payee",
      operator: "contains",
      value: "rewe",
      setPayeeName: "REWE",
      setCategoryId: food,
    });

    const dry = await json<Result>(
      await applyTo(w, `/${ruleId}/apply`, { scope: "unreviewed", dryRun: true }),
    );
    expect(dry).toMatchObject({ matched: 1, changed: 1 });
    expect(dry.transactions[0]).toMatchObject({
      accountName: "Giro",
      before: { payeeName: null, categoryName: null },
      after: { payeeName: "REWE", categoryName: "Essen" },
    });
    expect(await rowOf(id)).toMatchObject({ payeeId: null, categoryId: null });

    const done = await json<Result>(await applyTo(w, `/${ruleId}/apply`, { scope: "unreviewed" }));
    expect(done).toMatchObject({ matched: 1, changed: 1 });
    expect(await rowOf(id)).toMatchObject({ categoryId: food, approved: false });
    expect((await rowOf(id))?.payeeId).not.toBeNull();
    // Payee memory is not written.
    const [payee] = await database.db.select().from(payees);
    expect(payee?.lastCategoryId ?? null).toBeNull();

    // Applying again changes nothing.
    expect(await json<Result>(await applyTo(w, `/${ruleId}/apply`, {}))).toMatchObject({
      matched: 1,
      changed: 0,
    });
  });

  it("looks at the full remittance text for memo rules", async () => {
    const { w, giro, food } = await setup();
    const id = await importedRow(
      giro,
      bank(null, "EREF+ 1 CRED+ DE98ZZZ09999999999 SVWZ+ Beitrag"),
    );
    const ruleId = await rule(w, {
      field: "memo",
      operator: "contains",
      value: "DE98ZZZ09999999999",
      setCategoryId: food,
    });
    await applyTo(w, `/${ruleId}/apply`, {});
    expect((await rowOf(id))?.categoryId).toBe(food);
  });

  it("scope unreviewed skips approved, categorized rows; all includes them", async () => {
    const { w, giro, food, fun } = await setup();
    const open = await importedRow(giro, bank("REWE", "a"));
    const reviewed = await importedRow(giro, bank("REWE", "b"), {
      approved: true,
      categoryId: fun,
    });
    const ruleId = await rule(w, {
      field: "payee",
      operator: "equals",
      value: "rewe",
      setCategoryId: food,
    });
    expect(
      await json<Result>(await applyTo(w, `/${ruleId}/apply`, { scope: "unreviewed" })),
    ).toMatchObject({ changed: 1 });
    expect((await rowOf(open))?.categoryId).toBe(food);
    expect((await rowOf(reviewed))?.categoryId).toBe(fun);
    expect(
      await json<Result>(await applyTo(w, `/${ruleId}/apply`, { scope: "all" })),
    ).toMatchObject({ changed: 1 });
    expect((await rowOf(reviewed))?.categoryId).toBe(food);
  });

  it("lets an earlier rule keep winning; all rules gives the full outcome", async () => {
    const { w, giro, food, fun } = await setup();
    const id = await importedRow(giro, bank("REWE", "x"));
    await rule(w, { field: "payee", operator: "contains", value: "rewe", setCategoryId: fun });
    const late = await rule(w, {
      field: "payee",
      operator: "contains",
      value: "rewe",
      setPayeeName: "Rewe Markt",
      setCategoryId: food,
    });
    await applyTo(w, `/${late}/apply`, {});
    const afterOne = await rowOf(id);
    expect(afterOne?.categoryId).toBeNull();
    expect(afterOne?.payeeId).not.toBeNull();

    expect(await json<Result>(await applyTo(w, "/apply", {}))).toMatchObject({ changed: 1 });
    expect((await rowOf(id))?.categoryId).toBe(fun);
  });

  it("leaves transfers, starting balances, manual rows and tracking categories alone", async () => {
    const { w, giro, food, account } = await setup();
    const tracking = await account("Depot", "investment", false);
    const spare = await account("Spar");
    const raw = bank("REWE", "x");
    const manual = await importedRow(giro, null);
    const starting = await importedRow(giro, raw, { startingBalance: true });
    const half = await importedRow(giro, raw);
    const other = await importedRow(spare, raw);
    await database.db
      .update(transactions)
      .set({ transferTransactionId: other })
      .where(eq(transactions.id, half));
    await database.db
      .update(transactions)
      .set({ transferTransactionId: half })
      .where(eq(transactions.id, other));
    const onTracking = await importedRow(tracking, raw);
    await rule(w, {
      field: "payee",
      operator: "contains",
      value: "rewe",
      setPayeeName: "REWE",
      setCategoryId: food,
    });
    const res = await json<Result>(await applyTo(w, "/apply", { scope: "all" }));
    expect(res).toMatchObject({ matched: 1, changed: 1 });
    for (const id of [manual, starting, half, other]) {
      expect(await rowOf(id)).toMatchObject({ payeeId: null, categoryId: null });
    }
    const t = await rowOf(onTracking);
    expect(t?.categoryId).toBeNull();
    expect(t?.payeeId).not.toBeNull();
  });

  it("leaves splits alone (ADR 0014)", async () => {
    const { w, giro, food, fun } = await setup();
    const raw = bank("REWE SAGT DANKE", "Einkauf");
    const split = await importedRow(giro, raw);
    await database.db.insert(transactionSplits).values([
      { transactionId: split, amount: -1000, categoryId: fun, sortOrder: 0 },
      { transactionId: split, amount: -234, sortOrder: 1 },
    ]);
    await rule(w, {
      field: "payee",
      operator: "contains",
      value: "rewe",
      setPayeeName: "REWE",
      setCategoryId: food,
    });
    const res = await json<Result>(await applyTo(w, "/apply", { scope: "all" }));
    expect(res).toMatchObject({ matched: 0, changed: 0 });
    expect(await rowOf(split)).toMatchObject({ payeeId: null, categoryId: null });
    const lines = await database.db.select().from(transactionSplits);
    expect(lines.map((l) => l.categoryId).sort()).toEqual([fun, null].sort());
  });

  it("turns a row into a transfer when a rule sets a debt category (ADR 0020)", async () => {
    const { w, giro, account } = await setup();
    const loan = await account("Darlehen", "loan", false);
    const [group] = await database.db.select().from(categoryGroups);
    const [debt] = await database.db
      .insert(categories)
      .values({ workspaceId: w.home, groupId: group?.id, name: "Kredit" })
      .returning({ id: categories.id });
    const linked = await w.owner.request(
      "PUT",
      `/workspaces/${w.home}/categories/${debt?.id}/debt-account`,
      { accountId: loan },
    );
    expect(linked.status).toBe(200);
    const id = await importedRow(giro, bank("MEINE BANK", "Rate"), { amount: -50000 });
    const ruleId = await rule(w, {
      field: "payee",
      operator: "contains",
      value: "meine bank",
      setCategoryId: debt?.id,
    });

    const dry = await json<Result>(
      await applyTo(w, `/${ruleId}/apply`, { scope: "unreviewed", dryRun: true }),
    );
    expect(dry).toMatchObject({ changed: 1 });
    expect((await rowOf(id))?.transferTransactionId).toBeNull();

    await applyTo(w, `/${ruleId}/apply`, { scope: "unreviewed" });
    const row = await rowOf(id);
    expect(row).toMatchObject({ categoryId: debt?.id, approved: false });
    expect(row?.transferTransactionId).not.toBeNull();
    const [half] = await database.db
      .select()
      .from(transactions)
      .where(eq(transactions.accountId, loan));
    expect(half).toMatchObject({ amount: 50000, transferTransactionId: id });
  });

  it("turns a row into a transfer when a rule's payee action is a transfer", async () => {
    const { w, giro, account } = await setup();
    const savings = await account("Sparen", "savings", true);
    const id = await importedRow(giro, bank("SPARPLAN", "Sparen"), { amount: -20000 });
    const ruleId = await rule(w, {
      field: "payee",
      operator: "contains",
      value: "sparplan",
      setTransferAccountId: savings,
    });

    const dry = await json<Result & { transactions: { after: { transferAccountName: string } }[] }>(
      await applyTo(w, `/${ruleId}/apply`, { scope: "unreviewed", dryRun: true }),
    );
    expect(dry).toMatchObject({ changed: 1 });
    expect(dry.transactions[0]?.after.transferAccountName).toBe("Sparen");
    expect((await rowOf(id))?.transferTransactionId).toBeNull();

    await applyTo(w, `/${ruleId}/apply`, { scope: "unreviewed" });
    const row = await rowOf(id);
    expect(row).toMatchObject({ payeeId: null, approved: false });
    expect(row?.transferTransactionId).not.toBeNull();
    const [half] = await database.db
      .select()
      .from(transactions)
      .where(eq(transactions.accountId, savings));
    expect(half).toMatchObject({ amount: 20000, transferTransactionId: id });
  });

  it("rejects a transfer target of another budget and a payee next to it", async () => {
    const { w, giro } = await setup();
    const own = await w.owner.post(rules(w), {
      field: "payee",
      operator: "contains",
      value: "x",
      setTransferAccountId: giro,
      setPayeeName: "X",
    });
    expect(own.status).toBe(400);
    const foreign = await w.owner.post(rules(w), {
      field: "payee",
      operator: "contains",
      value: "x",
      setTransferAccountId: crypto.randomUUID(),
    });
    expect(foreign.status).toBe(400);
  });

  it("scopes to the budget, and viewers may only dry-run", async () => {
    const { w, giro, food } = await setup();
    const id = await importedRow(giro, bank("REWE", "x"));
    const ruleId = await rule(w, {
      field: "payee",
      operator: "contains",
      value: "rewe",
      setCategoryId: food,
    });
    expect((await applyTo(w, `/${ruleId}/apply`, {}, w.outsider)).status).toBe(404);
    expect((await w.owner.post(`/workspaces/${w.other}/rules/${ruleId}/apply`, {})).status).toBe(
      404,
    );
    expect((await applyTo(w, `/${crypto.randomUUID()}/apply`, {})).status).toBe(404);
    expect((await applyTo(w, "/nope/apply", {})).status).toBe(404);
    expect((await applyTo(w, `/${ruleId}/apply`, {}, w.viewer)).status).toBe(403);
    expect((await applyTo(w, "/apply", {}, w.viewer)).status).toBe(403);
    const dry = await applyTo(w, `/${ruleId}/apply`, { dryRun: true }, w.viewer);
    expect(dry.status).toBe(200);
    expect(await json<Result>(dry)).toMatchObject({ changed: 1 });
    expect((await rowOf(id))?.categoryId).toBeNull();
    expect((await applyTo(w, `/${ruleId}/apply`, { scope: "everything" })).status).toBe(400);
  });
});
