import { generateKeyPairSync } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  accounts,
  bankAccounts,
  bankConnections,
  bankProviderCredentials,
  categories,
  categoryGroups,
  ignoredImports,
  importRuns,
  payeeRules,
  payees,
  scheduledTransactions,
  transactionSplits,
  transactions,
} from "../db/schema.ts";
import type { Balance, Transaction } from "../integrations/enable-banking/types.ts";
import { SecretBox } from "../lib/secret-box.ts";
import { APP_URL, createTestApp, createTestDatabase, resolvingTransport } from "../test/harness.ts";
import { createWorld, json, type World } from "../test/world.ts";
import { type SyncOptions, syncConnection } from "./sync.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

const secrets = new SecretBox("test-secret-test-secret-test-secret-00");
const pem = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();

const PING = "https://hc.example.com/ping/abc";

/** A fake Enable Banking and Healthchecks. */
function fakeBank() {
  const state = {
    /** Pages of transactions per account uid; the continuation key is the next page's index. */
    pages: {} as Record<string, Transaction[][]>,
    balances: {} as Record<string, Balance[]>,
    /** HTTP status to answer with, per account uid. */
    errors: {} as Record<string, number>,
    calls: [] as { url: URL; method: string; headers: Record<string, string>; body: string }[],
    /** Pings that reached the fake Healthchecks transport. */
    pingCalls: [] as { url: URL; body: string }[],
  };
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    state.calls.push({
      url,
      method: init?.method ?? "GET",
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === "string" ? init.body : "",
    });
    const [, , uid, kind] = url.pathname.split("/");
    if (!uid) return new Response("{}", { status: 404 });
    const status = state.errors[uid];
    if (status) return new Response(JSON.stringify({ message: "nope" }), { status });
    if (kind === "balances") return Response.json({ balances: state.balances[uid] ?? [] });
    const pages = state.pages[uid] ?? [[]];
    const index = Number(url.searchParams.get("continuation_key") ?? 0);
    const wanted = url.searchParams.get("transaction_status");
    return Response.json({
      transactions: (pages[index] ?? []).filter((t) => !wanted || t.status === wanted),
      continuation_key: index + 1 < pages.length ? String(index + 1) : null,
    });
  };
  const eb = () => state.calls.filter((c) => c.url.hostname === "api.enablebanking.com");
  const pings = () =>
    state.pingCalls.map((c) => ({
      path: c.url.pathname.replace("/ping/abc", "") || "/",
      rid: c.url.searchParams.get("rid"),
      body: c.body,
    }));
  const healthchecks = {
    resolve: async () => [{ address: "93.184.216.34", family: 4 as const }],
    transport: resolvingTransport(async ({ url, body }) => {
      state.pingCalls.push({ url, body: body ?? "" });
      return { status: 200 };
    }),
  };
  return { state, fetch, eb, pings, healthchecks };
}

/** A request for the transaction feed itself, not the extra one for pending entries. */
const isBookedFetch = (c: { url: URL }) =>
  c.url.pathname.endsWith("/transactions") && !c.url.searchParams.has("transaction_status");

function bookTx(ref: string, amount: string, date: string, extra: Partial<Transaction> = {}) {
  return {
    entry_reference: ref,
    transaction_amount: { currency: "EUR", amount },
    credit_debit_indicator: "DBIT",
    status: "BOOK",
    booking_date: date,
    creditor: { name: "REWE" },
    remittance_information: ["Einkauf"],
    ...extra,
  } satisfies Transaction;
}

async function setup(
  w: World,
  {
    onBudget = true,
    healthcheck = true,
    importFrom = null as string | null,
    validUntil = new Date(Date.now() + 30 * 86_400_000),
    status = "active" as "active" | "expired" | "pending_authorization",
  } = {},
) {
  const { db } = database;
  const [credentials] = await db
    .insert(bankProviderCredentials)
    .values({ workspaceId: w.home, applicationId: "app", privateKeySealed: secrets.seal(pem) })
    .returning();
  const [connection] = await db
    .insert(bankConnections)
    .values({
      workspaceId: w.home,
      credentialsId: credentials?.id ?? "",
      aspspName: "Testbank",
      aspspCountry: "DE",
      status,
      sessionId: "s1",
      validUntil,
      healthcheckUrl: healthcheck ? PING : null,
    })
    .returning();
  const [account] = await db
    .insert(accounts)
    .values({ workspaceId: w.home, name: "Giro", type: "checking", onBudget, currency: "EUR" })
    .returning();
  const [bankAccount] = await db
    .insert(bankAccounts)
    .values({
      connectionId: connection?.id ?? "",
      remoteUid: "uid-1",
      accountId: account?.id ?? null,
      importFrom,
    })
    .returning();
  if (!(connection && account && bankAccount)) throw new Error("setup failed");
  return { connection, account, bankAccount };
}

function sync(
  bank: ReturnType<typeof fakeBank>,
  connectionId: string,
  options: SyncOptions = { trigger: "scheduled" },
) {
  return syncConnection(
    {
      db: database.db,
      secrets,
      fetch: bank.fetch,
      healthchecks: bank.healthchecks,
      appUrl: APP_URL,
    },
    connectionId,
    options,
  );
}

const txRows = (accountId: string) =>
  database.db
    .select()
    .from(transactions)
    .where(eq(transactions.accountId, accountId))
    .orderBy(transactions.date, transactions.amount);

describe("importing", () => {
  it("creates unapproved, cleared transactions with payee, memo and raw data", async () => {
    const w = await createWorld(database);
    const { connection, account, bankAccount } = await setup(w);
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [
      [
        bookTx("a", "12.50", "2026-03-10"),
        bookTx("b", "1000", "2026-03-11", {
          credit_debit_indicator: "CRDT",
          debtor: { name: "Arbeitgeber" },
          remittance_information: ["Gehalt", "Maerz"],
        }),
        bookTx("c", "5", "2026-03-12", { status: "CNCL" }),
      ],
    ];
    bank.state.balances["uid-1"] = [
      { balance_type: "ITAV", balance_amount: { currency: "EUR", amount: "1.00" } },
      { balance_type: "CLBD", balance_amount: { currency: "EUR", amount: "987.50" } },
    ];

    const outcome = await sync(bank, connection.id);
    if (outcome.kind !== "done") throw new Error("expected done");
    expect(outcome.run).toMatchObject({ status: "succeeded", trigger: "scheduled", error: null });
    expect(outcome.run.stats).toMatchObject({
      accounts: [{ fetched: 3, imported: 2, matched: 0, skipped: 1 }],
    });

    const rows = await txRows(account.id);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      date: "2026-03-10",
      amount: -1250,
      memo: "Einkauf",
      cleared: "cleared",
      approved: false,
      importId: "a",
      categoryId: null,
    });
    expect(rows[0]?.importData).toMatchObject({ entry_reference: "a" });
    expect(rows[1]).toMatchObject({ amount: 100000, memo: "Gehalt Maerz" });
    const names = (await database.db.select().from(payees)).map((p) => p.name).sort();
    expect(names).toEqual(["Arbeitgeber", "REWE"]);

    const [ba] = await database.db
      .select()
      .from(bankAccounts)
      .where(eq(bankAccounts.id, bankAccount.id));
    expect(ba?.bankBalance).toBe(98750);
    expect(ba?.bankBalanceAt).not.toBeNull();
    const [conn] = await database.db.select().from(bankConnections);
    expect(conn?.lastSyncedAt).not.toBeNull();
    expect(conn?.lastError).toBeNull();
  });

  it("does not import twice and fetches from the overlap window", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w, { importFrom: "2026-01-01" });
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [[bookTx("a", "1", "2026-03-10"), bookTx("b", "2", "2026-03-20")]];

    await sync(bank, connection.id);
    const second = await sync(bank, connection.id);

    expect(await txRows(account.id)).toHaveLength(2);
    if (second.kind !== "done") throw new Error("expected done");
    expect(second.run.stats).toMatchObject({
      accounts: [{ fetched: 2, imported: 0, matched: 0, skipped: 2 }],
    });
    const fetches = bank.eb().filter(isBookedFetch);
    expect(fetches[0]?.url.searchParams.get("date_from")).toBe("2026-01-01");
    expect(fetches[1]?.url.searchParams.get("date_from")).toBe("2026-03-10");
  });

  it("skips transactions booked before the import start", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w, { importFrom: "2026-03-05" });
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [
      [bookTx("old", "1", "2026-03-04"), bookTx("new", "2", "2026-03-05")],
    ];
    await sync(bank, connection.id);
    expect((await txRows(account.id)).map((t) => t.importId)).toEqual(["new"]);
  });

  it("never asks the bank for a start date in the future", async () => {
    const w = await createWorld(database);
    const { connection } = await setup(w, { importFrom: "2026-09-01" });
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [[]];
    const run = await syncConnection(
      {
        db: database.db,
        secrets,
        fetch: bank.fetch,
        healthchecks: bank.healthchecks,
        appUrl: APP_URL,
        today: () => "2026-03-10",
      },
      connection.id,
      { trigger: "scheduled" },
    );
    expect(run.kind).toBe("done");
    const fetches = bank.eb().filter(isBookedFetch);
    expect(fetches[0]?.url.searchParams.get("date_from")).toBe("2026-03-10");
  });

  it("follows continuation keys", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [
      [bookTx("a", "1", "2026-03-01")],
      [bookTx("b", "2", "2026-03-02")],
      [bookTx("c", "3", "2026-03-03")],
    ];
    await sync(bank, connection.id);
    expect(await txRows(account.id)).toHaveLength(3);
    expect(bank.eb().filter(isBookedFetch)).toHaveLength(3);
  });

  it("does not bring back transactions the user deleted", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    await database.db.insert(ignoredImports).values({ accountId: account.id, importId: "gone" });
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [
      [bookTx("gone", "1", "2026-03-01"), bookTx("kept", "2", "2026-03-02")],
    ];
    const outcome = await sync(bank, connection.id);
    expect((await txRows(account.id)).map((t) => t.importId)).toEqual(["kept"]);
    if (outcome.kind !== "done") throw new Error("expected done");
    expect(outcome.run.stats).toMatchObject({ accounts: [{ imported: 1, skipped: 1 }] });
  });

  it("keeps identical transactions without bank references apart", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    const bank = fakeBank();
    const coffee = bookTx("", "3.00", "2026-03-01");
    bank.state.pages["uid-1"] = [[coffee, coffee]];
    await sync(bank, connection.id);
    await sync(bank, connection.id);
    expect(await txRows(account.id)).toHaveLength(2);
  });
});

describe("matching hand-entered transactions", () => {
  async function entered(accountId: string, date: string, amount: number, extra = {}) {
    const [row] = await database.db
      .insert(transactions)
      .values({ accountId, date, amount, ...extra })
      .returning();
    if (!row) throw new Error("insert failed");
    return row;
  }

  it("lets the only candidate take over the import id", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    const mine = await entered(account.id, "2026-03-07", -1250, { memo: "Till" });
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [[bookTx("a", "12.50", "2026-03-10")]];

    const outcome = await sync(bank, connection.id);

    const rows = await txRows(account.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: mine.id,
      date: "2026-03-07",
      memo: "Till",
      importId: "a",
      approved: false,
      cleared: "cleared",
    });
    expect(rows[0]?.importData).toMatchObject({ entry_reference: "a" });
    if (outcome.kind !== "done") throw new Error("expected done");
    expect(outcome.run.stats).toMatchObject({ accounts: [{ imported: 0, matched: 1 }] });
  });

  it("keeps reconciled state when matching", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    await entered(account.id, "2026-03-10", -1250, { cleared: "reconciled" });
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [[bookTx("a", "12.50", "2026-03-10")]];
    await sync(bank, connection.id);
    expect((await txRows(account.id))[0]?.cleared).toBe("reconciled");
  });

  it("keeps a matched split a split (ADR 0014)", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    const split = await entered(account.id, "2026-03-10", -1250);
    await database.db.insert(transactionSplits).values([
      { transactionId: split.id, amount: -1000, sortOrder: 0 },
      { transactionId: split.id, amount: -250, sortOrder: 1 },
    ]);
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [[bookTx("a", "12.50", "2026-03-10")]];
    await sync(bank, connection.id);
    const rows = await txRows(account.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: split.id, importId: "a", categoryId: null });
    expect(await database.db.select().from(transactionSplits)).toHaveLength(2);
  });

  it("creates a new row when two candidates fit", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    await entered(account.id, "2026-03-08", -1250);
    await entered(account.id, "2026-03-09", -1250);
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [[bookTx("a", "12.50", "2026-03-10")]];
    await sync(bank, connection.id);
    const rows = await txRows(account.id);
    expect(rows).toHaveLength(3);
    expect(rows.filter((r) => r.importId === null)).toHaveLength(2);
  });

  it("ignores starting balances and candidates outside the window or with another amount", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    await entered(account.id, "2026-03-10", -1250, { startingBalance: true });
    await entered(account.id, "2026-02-01", -1250);
    await entered(account.id, "2026-03-10", -1251);
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [[bookTx("a", "12.50", "2026-03-10")]];
    await sync(bank, connection.id);
    expect((await txRows(account.id)).filter((r) => r.importId === "a")).toHaveLength(1);
    expect(await txRows(account.id)).toHaveLength(4);
  });

  it("matches both halves of a hand-entered transfer when both accounts are synced", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    const [savings] = await database.db
      .insert(accounts)
      .values({ workspaceId: w.home, name: "Tagesgeld", type: "savings", currency: "EUR" })
      .returning();
    if (!savings) throw new Error("setup failed");
    await database.db.insert(bankAccounts).values({
      connectionId: connection.id,
      remoteUid: "uid-2",
      accountId: savings.id,
    });
    const created = await w.owner.post(`/workspaces/${w.home}/transactions`, {
      accountId: account.id,
      transferAccountId: savings.id,
      date: "2026-03-08",
      amount: -5000,
    });
    expect(created.status).toBe(201);

    const bank = fakeBank();
    bank.state.pages["uid-1"] = [[bookTx("a", "50.00", "2026-03-10")]];
    bank.state.pages["uid-2"] = [
      [
        bookTx("b", "50.00", "2026-03-10", {
          credit_debit_indicator: "CRDT",
          debtor: { name: "Ich" },
        }),
      ],
    ];
    const outcome = await sync(bank, connection.id);
    if (outcome.kind !== "done") throw new Error("expected done");
    expect(outcome.run.status).toBe("succeeded");

    const [mine] = await txRows(account.id);
    const [theirs] = await txRows(savings.id);
    expect(await txRows(account.id)).toHaveLength(1);
    expect(await txRows(savings.id)).toHaveLength(1);
    expect(mine).toMatchObject({
      importId: "a",
      approved: false,
      cleared: "cleared",
      transferTransactionId: theirs?.id,
    });
    expect(theirs).toMatchObject({
      importId: "b",
      approved: false,
      cleared: "cleared",
      transferTransactionId: mine?.id,
    });
  });

  it("uses a candidate only once", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    await entered(account.id, "2026-03-10", -1250);
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [
      [bookTx("a", "12.50", "2026-03-10"), bookTx("b", "12.50", "2026-03-11")],
    ];
    await sync(bank, connection.id);
    expect(await txRows(account.id)).toHaveLength(2);
  });
});

describe("categorization", () => {
  async function category(w: World, name: string) {
    await w.owner.post(`/workspaces/${w.home}/category-groups`, { name: `G ${name}` });
    const list = await json<{ groups: { id: string; name: string }[] }>(
      await w.owner.get(`/workspaces/${w.home}/categories`),
    );
    const group = list.groups.find((g) => g.name === `G ${name}`);
    const res = await w.owner.post(`/workspaces/${w.home}/categories`, {
      groupId: group?.id,
      name,
    });
    expect(res.status).toBe(201);
    const after = await json<{
      groups: { categories: { id: string; name: string }[] }[];
    }>(await w.owner.get(`/workspaces/${w.home}/categories`));
    const found = after.groups.flatMap((g) => g.categories).find((c) => c.name === name);
    if (!found) throw new Error("category missing");
    return found.id;
  }

  it("applies rules, then the remembered category, without changing the memory", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    const groceries = await category(w, "Groceries");
    const fun = await category(w, "Fun");
    const [renamed] = await database.db
      .insert(payees)
      .values({ workspaceId: w.home, name: "Supermarkt" })
      .returning();
    const [aldi] = await database.db
      .insert(payees)
      .values({ workspaceId: w.home, name: "Aldi", lastCategoryId: fun })
      .returning();
    await database.db.insert(payeeRules).values([
      {
        workspaceId: w.home,
        sortOrder: 0,
        field: "payee",
        operator: "contains",
        value: "rewe",
        setPayeeId: renamed?.id ?? null,
        setCategoryId: groceries,
      },
    ]);
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [
      [
        bookTx("a", "1", "2026-03-01", { creditor: { name: "REWE Markt" } }),
        bookTx("b", "2", "2026-03-02", { creditor: { name: "ALDI" } }),
        bookTx("c", "3", "2026-03-03", { creditor: { name: "Unbekannt" } }),
      ],
    ];
    await sync(bank, connection.id);

    const rows = await txRows(account.id);
    expect(rows[0]).toMatchObject({ payeeId: renamed?.id, categoryId: groceries });
    expect(rows[1]).toMatchObject({ payeeId: aldi?.id, categoryId: fun });
    expect(rows[2]?.categoryId).toBeNull();
    const [unchanged] = await database.db
      .select()
      .from(payees)
      .where(eq(payees.id, aldi?.id ?? ""));
    expect(unchanged?.lastCategoryId).toBe(fun);
    const [rewe] = await database.db
      .select()
      .from(payees)
      .where(eq(payees.id, renamed?.id ?? ""));
    expect(rewe?.lastCategoryId).toBeNull();
  });

  it("shows the readable purpose but lets rules match the full bank text", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    const fun = await category(w, "Fun");
    await database.db.insert(payeeRules).values({
      workspaceId: w.home,
      field: "memo",
      operator: "contains",
      value: "DE98ZZZ09999999999",
      setCategoryId: fun,
    });
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [
      [
        bookTx("a", "1", "2026-03-01", {
          remittance_information: ["EREF+ 1 MREF+ M-1 CRED+ DE98ZZZ09999999999", "SVWZ+ Beitrag"],
        }),
      ],
    ];
    await sync(bank, connection.id);
    expect((await txRows(account.id))[0]).toMatchObject({ memo: "Beitrag", categoryId: fun });
  });

  it("never categorizes tracking accounts", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w, { onBudget: false });
    const fun = await category(w, "Fun");
    await database.db
      .insert(payees)
      .values({ workspaceId: w.home, name: "REWE", lastCategoryId: fun });
    await database.db.insert(payeeRules).values({
      workspaceId: w.home,
      field: "memo",
      operator: "contains",
      value: "einkauf",
      setCategoryId: fun,
    });
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [[bookTx("a", "1", "2026-03-01")]];
    await sync(bank, connection.id);
    expect((await txRows(account.id))[0]?.categoryId).toBeNull();
  });

  async function loanAccount(w: World, debt: string) {
    const [loan] = await database.db
      .insert(accounts)
      .values({
        workspaceId: w.home,
        name: "Darlehen",
        type: "loan",
        onBudget: false,
        currency: "EUR",
      })
      .returning();
    const linked = await w.owner.request(
      "PUT",
      `/workspaces/${w.home}/categories/${debt}/debt-account`,
      { accountId: loan?.id },
    );
    expect(linked.status).toBe(200);
    return loan?.id ?? "";
  }

  it("turns an import in a debt category into a transfer to the loan (ADR 0020)", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    const debt = await category(w, "Kredit");
    const loan = await loanAccount(w, debt);
    await database.db.insert(payeeRules).values({
      workspaceId: w.home,
      field: "payee",
      operator: "contains",
      value: "bank",
      setCategoryId: debt,
    });
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [
      [bookTx("a", "200", "2026-03-01", { creditor: { name: "Meine Bank" } })],
    ];
    await sync(bank, connection.id);

    const [paid] = await txRows(account.id);
    expect(paid).toMatchObject({ categoryId: debt, approved: false, payeeId: null });
    expect(paid?.transferTransactionId).not.toBeNull();
    // The booking is the bank's and waits for approval; the loan side is created.
    expect(paid?.importId).not.toBeNull();
    const [other] = await txRows(loan);
    expect(other).toMatchObject({ amount: -(paid?.amount ?? 0), categoryId: null });
    expect(other?.transferTransactionId).toBe(paid?.id);
  });

  it("turns an import into a transfer when a rule's payee action is a transfer", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    const [savings] = await database.db
      .insert(accounts)
      .values({
        workspaceId: w.home,
        name: "Sparen",
        type: "savings",
        onBudget: true,
        currency: "EUR",
      })
      .returning();
    await database.db.insert(payeeRules).values({
      workspaceId: w.home,
      field: "payee",
      operator: "contains",
      value: "bank",
      setTransferAccountId: savings?.id ?? null,
    });
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [
      [bookTx("a", "200", "2026-03-01", { creditor: { name: "Meine Bank" } })],
    ];
    await sync(bank, connection.id);

    const [sent] = await txRows(account.id);
    expect(sent).toMatchObject({ payeeId: null, approved: false });
    expect(sent?.transferTransactionId).not.toBeNull();
    const [other] = await txRows(savings?.id ?? "");
    expect(other).toMatchObject({ amount: -(sent?.amount ?? 0) });
    expect(other?.transferTransactionId).toBe(sent?.id);
  });

  it("ignores a transfer rule whose target is closed", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    const [savings] = await database.db
      .insert(accounts)
      .values({
        workspaceId: w.home,
        name: "Sparen",
        type: "savings",
        onBudget: true,
        currency: "EUR",
        closedAt: new Date(),
      })
      .returning();
    await database.db.insert(payeeRules).values({
      workspaceId: w.home,
      field: "memo",
      operator: "contains",
      value: "einkauf",
      setTransferAccountId: savings?.id ?? null,
    });
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [[bookTx("a", "1", "2026-03-01")]];
    await sync(bank, connection.id);
    expect((await txRows(account.id))[0]?.transferTransactionId).toBeNull();
  });

  it("keeps the import uncategorized when the loan is closed", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    const debt = await category(w, "Kredit");
    const loan = await loanAccount(w, debt);
    await w.owner.post(`/workspaces/${w.home}/accounts/${loan}/close`);
    await database.db.insert(payeeRules).values({
      workspaceId: w.home,
      field: "memo",
      operator: "contains",
      value: "einkauf",
      setCategoryId: debt,
    });
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [[bookTx("a", "1", "2026-03-01")]];
    await sync(bank, connection.id);
    const [row] = await txRows(account.id);
    expect(row).toMatchObject({ categoryId: null, transferTransactionId: null });
  });
});

describe("failures", () => {
  it("marks an expired connection, does not call the bank and fails the check", async () => {
    const w = await createWorld(database);
    const { connection } = await setup(w, { validUntil: new Date(Date.now() - 1000) });
    const bank = fakeBank();
    const outcome = await sync(bank, connection.id);
    if (outcome.kind !== "done") throw new Error("expected done");
    expect(outcome.retryable).toBe(false);
    expect(outcome.run.status).toBe("failed");
    const [conn] = await database.db.select().from(bankConnections);
    expect(conn?.status).toBe("expired");
    expect(bank.eb()).toHaveLength(0);
    const pings = bank.pings();
    expect(pings).toHaveLength(1);
    expect(pings[0]).toMatchObject({ path: "/fail", rid: outcome.run.id });
    expect(pings[0]?.body).toContain(`${APP_URL}/workspaces/${w.home}/bank`);
  });

  it("marks the connection expired when the bank refuses access", async () => {
    const w = await createWorld(database);
    const { connection } = await setup(w);
    const bank = fakeBank();
    bank.state.errors["uid-1"] = 401;
    const outcome = await sync(bank, connection.id);
    if (outcome.kind !== "done") throw new Error("expected done");
    expect(outcome).toMatchObject({ retryable: false, run: { status: "failed" } });
    const [conn] = await database.db.select().from(bankConnections);
    expect(conn?.status).toBe("expired");
    expect(bank.pings().map((p) => p.path)).toEqual(["/start", "/fail"]);
    expect(bank.pings()[1]?.body).toContain("renew");
  });

  it("flags server errors as retryable and keeps the connection active", async () => {
    const w = await createWorld(database);
    const { connection } = await setup(w);
    const bank = fakeBank();
    bank.state.errors["uid-1"] = 503;
    const outcome = await sync(bank, connection.id);
    if (outcome.kind !== "done") throw new Error("expected done");
    expect(outcome.retryable).toBe(true);
    expect(outcome.run.error).toContain("503");
    const [conn] = await database.db.select().from(bankConnections);
    expect(conn).toMatchObject({ status: "active", lastSyncedAt: null });
    expect(conn?.lastError).toContain("503");
  });

  it("does not retry client errors", async () => {
    const w = await createWorld(database);
    const { connection } = await setup(w);
    const bank = fakeBank();
    bank.state.errors["uid-1"] = 400;
    const outcome = await sync(bank, connection.id);
    expect(outcome).toMatchObject({ kind: "done", retryable: false });
  });

  it("does not sync connections that are not active", async () => {
    const w = await createWorld(database);
    const { connection } = await setup(w, { status: "pending_authorization" });
    const bank = fakeBank();
    expect(await sync(bank, connection.id)).toEqual({
      kind: "not_active",
      status: "pending_authorization",
    });
    expect(await database.db.select().from(importRuns)).toHaveLength(0);
    expect(await sync(bank, "00000000-0000-4000-8000-000000000000")).toEqual({
      kind: "not_found",
    });
  });

  it("never runs one connection twice at once", async () => {
    const w = await createWorld(database);
    const { connection } = await setup(w);
    const bank = fakeBank();
    const [a, b] = await Promise.all([sync(bank, connection.id), sync(bank, connection.id)]);
    expect([a.kind, b.kind].sort()).toEqual(["busy", "done"]);
  });
});

describe("Healthchecks", () => {
  it("pings start and success with the run id and a summary", async () => {
    const w = await createWorld(database);
    const { connection } = await setup(w);
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [[bookTx("a", "1", "2026-03-01")]];
    const outcome = await sync(bank, connection.id);
    if (outcome.kind !== "done") throw new Error("expected done");
    const pings = bank.pings();
    expect(pings.map((p) => p.path)).toEqual(["/start", "/"]);
    expect(pings.every((p) => p.rid === outcome.run.id)).toBe(true);
    expect(pings[1]?.body).toContain("1 new");
  });

  it("sends no pings to internal addresses, logs without the URL, and still imports", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    const secretUrl = "http://192.168.1.1/ping/SECRET";
    await database.db
      .update(bankConnections)
      .set({ healthcheckUrl: secretUrl })
      .where(eq(bankConnections.id, connection.id));
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [[bookTx("a", "1", "2026-03-01")]];
    const warnings: { obj: object; msg: string }[] = [];
    const outcome = await syncConnection(
      {
        db: database.db,
        secrets,
        fetch: bank.fetch,
        healthchecks: bank.healthchecks,
        appUrl: APP_URL,
        log: { warn: (obj, msg) => warnings.push({ obj, msg }), error: () => {} },
      },
      connection.id,
      { trigger: "scheduled" },
    );
    expect(outcome.kind === "done" && outcome.run.status).toBe("succeeded");
    expect(await txRows(account.id)).toHaveLength(1);
    expect(bank.pings()).toEqual([]);
    expect(warnings.map((w) => w.msg)).toEqual([
      "healthcheck ping failed",
      "healthcheck ping failed",
    ]);
    expect(JSON.stringify(warnings)).not.toMatch(/SECRET|192\.168/);
    expect(warnings[0]?.obj).toMatchObject({ outcome: "rejected", connectionId: connection.id });
  });

  it("sends no pings without a URL", async () => {
    const w = await createWorld(database);
    const { connection } = await setup(w, { healthcheck: false });
    const bank = fakeBank();
    await sync(bank, connection.id);
    expect(bank.pings()).toEqual([]);
  });
});

describe("routes", () => {
  async function app(w: World, bank: ReturnType<typeof fakeBank>) {
    const { client } = createTestApp(database.db, {
      fetch: bank.fetch,
      healthchecks: bank.healthchecks,
    });
    const owner = client();
    expect((await owner.signIn("owner@example.com")).status).toBe(200);
    const viewer = client();
    expect((await viewer.signIn("viewer@example.com")).status).toBe(200);
    return { owner, viewer, w };
  }

  it("syncs now with the user's address and lists the runs", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [[bookTx("a", "1", "2026-03-01")]];
    const { owner, viewer } = await app(w, bank);

    const res = await owner.post(`/workspaces/${w.home}/bank/connections/${connection.id}/sync`);
    expect(res.status).toBe(200);
    const { run } = await json<{ run: { status: string; trigger: string } }>(res);
    expect(run).toMatchObject({ status: "succeeded", trigger: "manual" });
    expect(await txRows(account.id)).toHaveLength(1);

    const runs = await json<{ runs: { id: string }[] }>(
      await viewer.get(`/workspaces/${w.home}/bank/connections/${connection.id}/runs`),
    );
    expect(runs.runs).toHaveLength(1);
    expect(
      (await viewer.post(`/workspaces/${w.home}/bank/connections/${connection.id}/sync`)).status,
    ).toBe(403);
  });

  it("scopes connections to the budget", async () => {
    const w = await createWorld(database);
    const { connection } = await setup(w);
    const { owner } = await app(w, fakeBank());
    expect(
      (await owner.post(`/workspaces/${w.other}/bank/connections/${connection.id}/sync`)).status,
    ).toBe(404);
    expect(
      (await owner.get(`/workspaces/${w.other}/bank/connections/${connection.id}/runs`)).status,
    ).toBe(404);
    expect((await owner.get(`/workspaces/${w.home}/bank/connections/nope/runs`)).status).toBe(404);
  });

  it("answers 409 for connections that can't sync", async () => {
    const w = await createWorld(database);
    const { connection } = await setup(w, { status: "pending_authorization" });
    const { owner } = await app(w, fakeBank());
    expect(
      (await owner.post(`/workspaces/${w.home}/bank/connections/${connection.id}/sync`)).status,
    ).toBe(409);
  });
});

// Keeps the unused-import linter honest about helpers used only in some tests.
void and;

describe("scheduled transactions", () => {
  async function schedule(
    w: World,
    accountId: string,
    values: Partial<typeof scheduledTransactions.$inferInsert> = {},
  ) {
    const nextDate = values.nextDate ?? "2026-03-10";
    const [row] = await database.db
      .insert(scheduledTransactions)
      .values({
        workspaceId: w.home,
        accountId,
        nextDate,
        anchorDate: nextDate,
        frequencyUnit: "month",
        amount: -1250,
        ...values,
      })
      .returning();
    if (!row) throw new Error("insert failed");
    return row;
  }
  const syncOn = (bank: ReturnType<typeof fakeBank>, connectionId: string, today: string) =>
    syncConnection(
      {
        db: database.db,
        secrets,
        fetch: bank.fetch,
        healthchecks: bank.healthchecks,
        appUrl: APP_URL,
        today: () => today,
      },
      connectionId,
      { trigger: "scheduled" },
    );
  const reviewCount = async (w: World) =>
    (
      await json<{ count: number }>(
        await w.owner.get(`/workspaces/${w.home}/transactions/review-count`),
      )
    ).count;
  async function category(w: World) {
    const [group] = await database.db
      .insert(categoryGroups)
      .values({ workspaceId: w.home, name: "Alltag" })
      .returning({ id: categoryGroups.id });
    const [row] = await database.db
      .insert(categories)
      .values({ workspaceId: w.home, groupId: group?.id, name: "Essen" })
      .returning({ id: categories.id });
    return row?.id as string;
  }

  it("enters due occurrences before the import, which then confirms them without review", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    const food = await category(w);
    await schedule(w, account.id, { categoryId: food });
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [[bookTx("a", "12.50", "2026-03-12")]];

    await syncOn(bank, connection.id, "2026-03-12");

    const rows = await txRows(account.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      date: "2026-03-10",
      importId: "a",
      cleared: "cleared",
      approved: true,
      fromSchedule: true,
      categoryId: food,
    });
    const [next] = await database.db.select().from(scheduledTransactions);
    expect(next?.nextDate).toBe("2026-04-10");
    expect(await reviewCount(w)).toBe(0);
  });

  it("leaves hand-entered matches unapproved", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    const food = await category(w);
    await database.db
      .insert(transactions)
      .values({ accountId: account.id, date: "2026-03-09", amount: -1250, categoryId: food });
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [[bookTx("a", "12.50", "2026-03-10")]];
    await syncOn(bank, connection.id, "2026-03-12");
    const [row] = await txRows(account.id);
    expect(row).toMatchObject({ importId: "a", approved: false, fromSchedule: false });
    expect(await reviewCount(w)).toBe(1);
  });

  it("never changes the cleared state of a reconciled transaction it matches", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    await database.db.insert(transactions).values({
      accountId: account.id,
      date: "2026-03-09",
      amount: -1250,
      cleared: "reconciled",
    });
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [[bookTx("a", "12.50", "2026-03-10")]];
    await syncOn(bank, connection.id, "2026-03-12");
    const [row] = await txRows(account.id);
    expect(row).toMatchObject({ importId: "a", cleared: "reconciled" });
  });

  it("matches an occurrence the bank booked before the due date and enters it once", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    const food = await category(w);
    await schedule(w, account.id, { categoryId: food, memo: "Abo" });
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [[bookTx("a", "12.50", "2026-03-04")]];

    const outcome = await syncOn(bank, connection.id, "2026-03-05");

    const rows = await txRows(account.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      date: "2026-03-10",
      importId: "a",
      cleared: "cleared",
      approved: true,
      fromSchedule: true,
      memo: "Abo",
      categoryId: food,
    });
    expect(rows[0]?.importData).toMatchObject({ entry_reference: "a" });
    if (outcome.kind !== "done") throw new Error("expected done");
    expect(outcome.run.stats).toMatchObject({ accounts: [{ imported: 0, matched: 1 }] });
    const [advanced] = await database.db.select().from(scheduledTransactions);
    expect(advanced?.nextDate).toBe("2026-04-10");
    expect(await reviewCount(w)).toBe(0);

    // On the due day, and the next sync, nothing is entered again.
    await syncOn(bank, connection.id, "2026-03-10");
    await syncOn(bank, connection.id, "2026-03-11");
    expect(await txRows(account.id)).toHaveLength(1);
  });

  it("does not match an occurrence outside the window or with another amount", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    await schedule(w, account.id, { nextDate: "2026-03-20" });
    await schedule(w, account.id, { nextDate: "2026-03-08", amount: -999 });
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [[bookTx("a", "12.50", "2026-03-04")]];
    await syncOn(bank, connection.id, "2026-03-05");
    const rows = await txRows(account.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ importId: "a", approved: false, fromSchedule: false });
    expect(await database.db.select().from(scheduledTransactions)).toHaveLength(2);
  });

  it("counts a transaction and a pending occurrence as two candidates", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    await database.db
      .insert(transactions)
      .values({ accountId: account.id, date: "2026-03-03", amount: -1250 });
    await schedule(w, account.id);
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [[bookTx("a", "12.50", "2026-03-04")]];
    await syncOn(bank, connection.id, "2026-03-05");
    const rows = await txRows(account.id);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.importId === "a")).toMatchObject({ approved: false });
    const [untouched] = await database.db.select().from(scheduledTransactions);
    expect(untouched?.nextDate).toBe("2026-03-10");
  });

  it("matches one occurrence per import for a weekly schedule", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    await schedule(w, account.id, { nextDate: "2026-03-06", frequencyUnit: "week" });
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [
      [bookTx("a", "12.50", "2026-03-05"), bookTx("b", "12.50", "2026-03-12")],
    ];
    await syncOn(bank, connection.id, "2026-03-05");
    const rows = await txRows(account.id);
    expect(rows.map((r) => [r.date, r.importId, r.approved])).toEqual([
      ["2026-03-06", "a", true],
      ["2026-03-13", "b", true],
    ]);
  });

  it("enters a recurring transfer when either side's import arrives early", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    const [other] = await database.db
      .insert(accounts)
      .values({ workspaceId: w.home, name: "Tagesgeld", type: "savings", currency: "EUR" })
      .returning();
    if (!other) throw new Error("insert failed");
    // From the synced account to the other one: the import is the outgoing half.
    await schedule(w, account.id, { transferAccountId: other.id, amount: -5000 });
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [[bookTx("a", "50", "2026-03-04")]];
    await syncOn(bank, connection.id, "2026-03-05");
    const [half] = await txRows(account.id);
    const [counterpart] = await txRows(other.id);
    expect(half).toMatchObject({
      amount: -5000,
      importId: "a",
      cleared: "cleared",
      approved: true,
      fromSchedule: true,
      transferTransactionId: counterpart?.id,
    });
    expect(counterpart).toMatchObject({
      amount: 5000,
      importId: null,
      approved: true,
      fromSchedule: true,
    });

    // From the other account into the synced one: the import is the incoming half.
    await database.db.delete(scheduledTransactions);
    await database.db.delete(transactions);
    await schedule(w, other.id, { transferAccountId: account.id, amount: -7000 });
    bank.state.pages["uid-1"] = [
      [bookTx("b", "70", "2026-03-04", { credit_debit_indicator: "CRDT" })],
    ];
    await syncOn(bank, connection.id, "2026-03-05");
    const [incoming] = await txRows(account.id);
    expect(incoming).toMatchObject({
      amount: 7000,
      importId: "b",
      approved: true,
      fromSchedule: true,
    });
    expect(await txRows(other.id)).toHaveLength(1);
    const [moved] = await database.db.select().from(scheduledTransactions);
    expect(moved?.nextDate).toBe("2026-04-10");
  });

  it("keeps the sync working when entering scheduled transactions fails", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    const [other] = await database.db
      .insert(accounts)
      .values({
        workspaceId: w.home,
        name: "Zu",
        type: "savings",
        currency: "EUR",
        closedAt: new Date(),
      })
      .returning();
    await schedule(w, account.id, { transferAccountId: other?.id ?? null });
    const bank = fakeBank();
    bank.state.pages["uid-1"] = [[bookTx("a", "1", "2026-03-12")]];
    const outcome = await syncOn(bank, connection.id, "2026-03-12");
    if (outcome.kind !== "done") throw new Error("expected done");
    expect(outcome.run.status).toBe("succeeded");
    expect(await txRows(account.id)).toHaveLength(1);
  });
});

describe("pending transactions", () => {
  const pendTx = (ref: string, amount: string, date: string, extra: Partial<Transaction> = {}) =>
    bookTx(ref, amount, date, { status: "PDNG", booking_date: null, value_date: date, ...extra });

  async function run(bank: ReturnType<typeof fakeBank>, connectionId: string, feed: Transaction[]) {
    bank.state.pages["uid-1"] = [feed];
    const outcome = await sync(bank, connectionId);
    if (outcome.kind !== "done") throw new Error("expected done");
    expect(outcome.run.error).toBeNull();
    return outcome;
  }

  it("imports pending entries as uncleared, pending and unapproved", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    const bank = fakeBank();
    await run(bank, connection.id, [pendTx("p1", "5", "2026-03-12")]);

    const [row] = await txRows(account.id);
    expect(row).toMatchObject({
      amount: -500,
      pending: true,
      cleared: "uncleared",
      approved: false,
      importId: "p1",
    });
    expect(bank.eb().some((c) => c.url.searchParams.get("transaction_status") === "PDNG")).toBe(
      true,
    );
  });

  it("follows date and amount while pending, without duplicating", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    const bank = fakeBank();
    await run(bank, connection.id, [pendTx("p1", "5", "2026-03-12")]);
    await run(bank, connection.id, [pendTx("p1", "5.50", "2026-03-13")]);

    const rows = await txRows(account.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount: -550, date: "2026-03-13", pending: true });
  });

  it("turns a pending row into the booking when the id stays", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    const bank = fakeBank();
    await run(bank, connection.id, [pendTx("p1", "5", "2026-03-12")]);
    await database.db
      .update(transactions)
      .set({ memo: "my note" })
      .where(eq(transactions.accountId, account.id));
    await run(bank, connection.id, [bookTx("p1", "5", "2026-03-13")]);

    const rows = await txRows(account.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      pending: false,
      cleared: "cleared",
      date: "2026-03-13",
      memo: "my note",
    });
  });

  it("turns a pending row into the booking when the id changes", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    const bank = fakeBank();
    await run(bank, connection.id, [pendTx("p1", "5", "2026-03-12")]);
    const [pendingRow] = await txRows(account.id);
    const outcome = await run(bank, connection.id, [bookTx("b1", "5.00", "2026-03-14")]);

    const rows = await txRows(account.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: pendingRow?.id,
      importId: "b1",
      pending: false,
      cleared: "cleared",
      date: "2026-03-14",
    });
    expect(outcome.run.stats).toMatchObject({ accounts: [{ matched: 1, imported: 0 }] });

    // The next sync still sees the booking in its overlap window and leaves it alone.
    await run(bank, connection.id, [bookTx("b1", "5.00", "2026-03-14")]);
    expect(await txRows(account.id)).toHaveLength(1);
  });

  it("deletes a pending row the bank no longer lists", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    const bank = fakeBank();
    await run(bank, connection.id, [
      pendTx("p1", "5", "2026-03-12"),
      bookTx("a", "1", "2026-03-10"),
    ]);
    await run(bank, connection.id, [bookTx("a", "1", "2026-03-10")]);

    const rows = await txRows(account.id);
    expect(rows.map((r) => r.importId)).toEqual(["a"]);
  });

  it("keeps pending rows when the bank refuses to list them", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    const bank = fakeBank();
    await run(bank, connection.id, [pendTx("p1", "5", "2026-03-12")]);
    // The fake answers every request alike, so refuse the pending request on its own.
    const fetch = bank.fetch;
    bank.fetch = async (input, init) => {
      if (new URL(String(input)).searchParams.get("transaction_status")) {
        return new Response("{}", { status: 400 });
      }
      return fetch(input, init);
    };
    bank.state.pages["uid-1"] = [[]];
    await sync(bank, connection.id);
    expect(await txRows(account.id)).toHaveLength(1);
  });

  it("does not import a pending entry that matches a hand-entered transaction", async () => {
    const w = await createWorld(database);
    const { connection, account } = await setup(w);
    await database.db
      .insert(transactions)
      .values({ accountId: account.id, date: "2026-03-12", amount: -500, approved: true });
    const bank = fakeBank();
    await run(bank, connection.id, [pendTx("p1", "5", "2026-03-12")]);
    expect(await txRows(account.id)).toHaveLength(1);

    // The booking takes the hand-entered row over, as before.
    await run(bank, connection.id, [bookTx("b1", "5", "2026-03-13")]);
    const rows = await txRows(account.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ importId: "b1", pending: false });
  });
});
