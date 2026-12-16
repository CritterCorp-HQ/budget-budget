import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestApp, createTestDatabase, type TestClient } from "../test/harness.ts";
import { json } from "../test/world.ts";
import { TODAY, YNAB_BUDGET_ID, ynabFixture } from "./fixture.ts";
import type { ImportReport } from "./import.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

const TOKEN = "ynab-secret-token-0123456789abcdef";

/** A fake YNAB: serves the fixture (or what `export` returns) for the right token only. */
function fakeYnab(options: { budget?: () => unknown; status?: number } = {}) {
  const calls: { url: string; authorization: string | null }[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = String(input);
    const authorization = new Headers(init?.headers).get("authorization");
    calls.push({ url, authorization });
    if (options.status) return new Response("{}", { status: options.status });
    if (authorization !== `Bearer ${TOKEN}`) {
      return new Response(JSON.stringify({ error: { id: "401", detail: "Unauthorized" } }), {
        status: 401,
      });
    }
    if (url === "https://api.ynab.com/v1/plans") {
      return Response.json({
        data: {
          plans: [
            {
              id: YNAB_BUDGET_ID,
              name: "Haushalt (YNAB)",
              last_modified_on: "2026-11-15T10:00:00Z",
              currency_format: { iso_code: "EUR" },
            },
          ],
        },
      });
    }
    if (url === `https://api.ynab.com/v1/plans/${YNAB_BUDGET_ID}`) {
      return Response.json({
        data: { plan: options.budget ? options.budget() : ynabFixture(), server_knowledge: 1 },
      });
    }
    return new Response(JSON.stringify({ error: { id: "404" } }), { status: 404 });
  });
  return { fetch, calls };
}

async function setup(ynab = fakeYnab()) {
  const { client } = createTestApp(database.db, { fetch: ynab.fetch, today: () => TODAY });
  const owner = client();
  await owner.signUp("owner@example.com", "Olga");
  return { owner, ynab };
}

interface ImportResponse {
  workspaceId: string | null;
  report: ImportReport;
}
const importBody = (extra: object = {}) => ({
  token: TOKEN,
  ynabBudgetId: YNAB_BUDGET_ID,
  ...extra,
});
async function doImport(owner: TestClient, extra: object = {}) {
  const res = await owner.post("/ynab/import", importBody(extra));
  expect(res.status).toBe(200);
  return json<ImportResponse>(res);
}

async function count(table: string) {
  const { rows } = await database.client.query<{ n: number }>(
    `select count(*)::int n from ${table}`,
  );
  return rows[0]?.n ?? 0;
}

describe("POST /api/ynab/budgets", () => {
  it("lists the budgets of the token", async () => {
    const { owner } = await setup();
    const res = await owner.post("/ynab/budgets", { token: TOKEN });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({
      budgets: [
        {
          id: YNAB_BUDGET_ID,
          name: "Haushalt (YNAB)",
          lastModifiedOn: "2026-11-15T10:00:00Z",
          currency: "EUR",
        },
      ],
    });
  });

  it("requires a session", async () => {
    const { client } = createTestApp(database.db, { fetch: fakeYnab().fetch });
    const res = await client().post("/ynab/budgets", { token: TOKEN });
    expect(res.status).toBe(401);
  });

  it("answers 400 for a token YNAB doesn't accept", async () => {
    const { owner } = await setup();
    const res = await owner.post("/ynab/budgets", { token: "wrong-token-wrong-token" });
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({ error: "invalid_token" });
  });

  it("rejects a malformed token without calling YNAB", async () => {
    const { owner, ynab } = await setup();
    expect((await owner.post("/ynab/budgets", { token: "has space in it" })).status).toBe(400);
    expect((await owner.post("/ynab/budgets", { token: "short" })).status).toBe(400);
    expect(ynab.fetch).not.toHaveBeenCalled();
  });

  it("passes on YNAB's rate limit and outages", async () => {
    const limited = await setup(fakeYnab({ status: 429 }));
    const res = await limited.owner.post("/ynab/budgets", { token: TOKEN });
    expect(res.status).toBe(429);
    expect(await json(res)).toEqual({ error: "ynab_rate_limited" });

    await database.reset();
    const down = await setup(fakeYnab({ status: 503 }));
    expect((await down.owner.post("/ynab/budgets", { token: TOKEN })).status).toBe(502);
  });

  it("limits the size of the body", async () => {
    const { owner } = await setup();
    const res = await owner.post("/ynab/budgets", { token: TOKEN, padding: "x".repeat(20_000) });
    expect(res.status).toBe(413);
  });
});

describe("POST /api/ynab/import", () => {
  it("creates a new budget with everything, owned by the importing user", async () => {
    const { owner, ynab } = await setup();
    const { workspaceId, report } = await doImport(owner);
    expect(workspaceId).toBeTruthy();

    // Exactly one request for the full budget.
    expect(ynab.calls.filter((c) => c.url.endsWith(`/plans/${YNAB_BUDGET_ID}`))).toHaveLength(1);
    expect(ynab.calls).toHaveLength(1);

    const me = await json<{
      workspaces: { id: string; name: string; role: string }[];
    }>(await owner.get("/me"));
    expect(me.workspaces.find((b) => b.id === workspaceId)).toEqual({
      id: workspaceId,
      name: "Haushalt (YNAB)",
      role: "owner",
    });
    expect(await json(await owner.get(`/workspaces/${workspaceId}/budget-settings`))).toMatchObject(
      {
        currency: "EUR",
      },
    );

    expect(report.counts).toMatchObject({
      accounts: 7,
      closedAccounts: 1,
      categoryGroups: 4,
      categories: 9,
      paymentCategories: 1,
      debtCategories: 1,
      payees: 4,
      transactions: 27,
      transfers: 4,
      splitTransactions: 2,
      splitLines: 4,
      scheduledTransactions: 9,
      targets: 7,
      assignments: 15,
    });
    expect(await count("workspaces")).toBe(1);
    expect(await count("transactions")).toBe(27);
    expect(await count("transaction_splits")).toBe(4);
    expect(await count("scheduled_transactions")).toBe(9);
    expect(await count("category_targets")).toBe(7);
    expect(await count("categories where debt_account_id is not null")).toBe(1);
  });

  it("takes the name from the request and falls back to YNAB's", async () => {
    const { owner } = await setup();
    const { workspaceId } = await doImport(owner, { name: "  Mein Haushalt " });
    const budget = await json<{ name: string }>(await owner.get(`/workspaces/${workspaceId}`));
    expect(budget.name).toBe("Mein Haushalt");
  });

  it("reproduces the account balances exactly", async () => {
    const { owner } = await setup();
    const { workspaceId, report } = await doImport(owner);
    const list = await json<{
      accounts: {
        name: string;
        balance: number;
        onBudget: boolean;
        type: string;
        paymentCategoryId: string | null;
      }[];
      totals: { onBudget: number; tracking: number };
    }>(await owner.get(`/workspaces/${workspaceId}/accounts?includeClosed=true`));
    const balances = Object.fromEntries(list.accounts.map((a) => [a.name, a.balance]));
    expect(balances).toEqual({
      Girokonto: 804000,
      Tagesgeld: 155000,
      Bargeld: 9000,
      Visa: 0,
      "Altes Konto": 0,
      Autokredit: -970000,
      Depot: 500000,
    });
    expect(report.balances.every((b) => b.match && b.ours === b.ynab)).toBe(true);
    expect(report.balances).toHaveLength(7);
    // The card has its payment category.
    expect(list.accounts.find((a) => a.name === "Visa")?.paymentCategoryId).not.toBeNull();
    expect(list.accounts.find((a) => a.name === "Girokonto")?.paymentCategoryId).toBeNull();
  });

  it("links both halves of every transfer and balances the lines of every split", async () => {
    const { owner } = await setup();
    await doImport(owner);
    const { rows: halves } = await database.client.query<{ n: number }>(`
      select count(*)::int n from transactions a join transactions b
        on a.transfer_transaction_id = b.id and b.transfer_transaction_id = a.id
        and a.amount = -b.amount and a.account_id <> b.account_id`);
    expect(halves[0]?.n).toBe(8);
    expect(await count("transactions where transfer_transaction_id is not null")).toBe(8);

    const { rows: splits } = await database.client.query<{
      amount: number;
      total: number;
      n: number;
    }>(`
      select t.amount::int, sum(s.amount)::int total, count(*)::int n
      from transactions t join transaction_splits s on s.transaction_id = t.id group by t.id`);
    expect(splits).toHaveLength(2);
    for (const s of splits) expect(s.total).toBe(s.amount);

    // Starting balances are marked; the on-budget half to a tracking account keeps its category.
    expect(await count("transactions where starting_balance")).toBe(6);
    const { rows: loan } = await database.client.query<{ category: string | null }>(`
      select c.name category from transactions t
      join accounts a on a.id = t.account_id and a.name = 'Girokonto'
      left join categories c on c.id = t.category_id
      join transactions o on o.id = t.transfer_transaction_id
      join accounts oa on oa.id = o.account_id and oa.name = 'Autokredit'`);
    expect(loan).toEqual([{ category: "Kredit" }]);
  });

  it("makes a working budget: the month summary shows what the report says", async () => {
    const { owner } = await setup();
    const { workspaceId, report } = await doImport(owner);
    const categories = await json<{
      groups: {
        name: string;
        categories: {
          id: string;
          name: string;
          hidden: boolean;
          paymentAccountId: string | null;
        }[];
      }[];
    }>(await owner.get(`/workspaces/${workspaceId}/categories`));
    const byName = Object.fromEntries(
      categories.groups.flatMap((g) => g.categories).map((c) => [c.name, c]),
    );
    expect(categories.groups.map((g) => g.name)).toEqual([
      "Fixkosten",
      "Alltag",
      "Kreditkartenzahlungen",
      "Altlasten",
    ]);
    expect(byName.Abos?.hidden).toBe(true);

    const summary = await json<{
      categories: Record<string, { assigned: number; activity: number; available: number }>;
      readyToAssign: number;
    }>(await owner.get(`/workspaces/${workspaceId}/months/2026-11`));
    const available = (name: string) => summary.categories[byName[name]?.id ?? ""]?.available;
    expect(available("Miete")).toBe(90000);
    expect(available("Lebensmittel")).toBe(40000);
    expect(available("Strom")).toBe(13000);
    expect(available("Tanken")).toBe(20000);
    expect(available("Kredit")).toBe(30000);
    expect(available("Visa")).toBe(0);
    expect(summary.readyToAssign).toBe(685000);

    // The report lists exactly the differences to YNAB: Tanken and Ready to Assign.
    expect(report.month).toBe("2026-11");
    expect(report.availableDifferences).toEqual([
      { category: "Tanken", group: "Alltag", ours: 20000, ynab: 19000 },
    ]);
    expect(report.readyToAssign).toEqual({ ours: 685000, ynab: 680000 });
    expect(report.availableCompared).toBe(7);
  });

  it("lists what was not imported and why", async () => {
    const { owner } = await setup();
    const { report } = await doImport(owner);
    const codes = Object.fromEntries(report.items.map((i) => [i.code, i.count]));
    expect(codes).toMatchObject({
      scheduled_twice_a_month: 1,
      scheduled_split: 1,
      scheduled_frequency_unknown: 1,
      scheduled_account_missing: 1,
      split_transfer_line: 1,
      transfer_split_counterpart: 1,
      goal_unsupported: 1,
      category_without_group: 1,
      assignment_removed_category: 1,
      scheduled_due: 2,
    });
    const twice = report.items.find((i) => i.code === "scheduled_twice_a_month");
    expect(twice?.level).toBe("skipped");
    expect(twice?.examples[0]?.subject).toContain("Girokonto");
  });

  it("previews with a dry run: same report, nothing kept", async () => {
    const { owner } = await setup();
    const preview = await doImport(owner, { dryRun: true });
    expect(preview.workspaceId).toBeNull();
    expect(await count("workspaces")).toBe(0);
    expect(await count("accounts")).toBe(0);
    expect(await count("transactions")).toBe(0);
    expect(await count("workspace_members")).toBe(0);

    const real = await doImport(owner);
    expect(real.report).toEqual(preview.report);
    expect(await count("workspaces")).toBe(1);
  });

  it("can be repeated: every import is a new budget", async () => {
    const { owner } = await setup();
    const first = await doImport(owner);
    const second = await doImport(owner);
    expect(first.workspaceId).not.toBe(second.workspaceId);
    expect(await count("workspaces")).toBe(2);
    expect(await count("transactions")).toBe(54);
  });

  it("never stores or logs the token", async () => {
    const logs: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logs.push(args.map(String).join(" "));
      }),
    );
    try {
      const { owner } = await setup();
      await owner.post("/ynab/budgets", { token: "wrong-token-wrong-token" });
      await doImport(owner);
      await doImport(owner, { dryRun: true });
      await owner.post("/ynab/import", importBody({ ynabBudgetId: "does-not-exist" }));
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(logs.join("\n")).not.toContain(TOKEN);

    const { rows: tables } = await database.client.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'",
    );
    expect(tables.length).toBeGreaterThan(10);
    for (const { table_name } of tables) {
      const { rows } = await database.client.query<{ row: string }>(
        `select t::text as row from "${table_name}" t`,
      );
      for (const { row } of rows) expect(row).not.toContain(TOKEN);
    }
  });

  it("answers 404 for a budget YNAB doesn't know", async () => {
    const { owner } = await setup();
    const res = await owner.post("/ynab/import", importBody({ ynabBudgetId: "no-such-budget" }));
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({ error: "ynab_budget_not_found" });
  });

  it("answers 400 for an invalid token", async () => {
    const { owner } = await setup();
    const res = await owner.post("/ynab/import", importBody({ token: "wrong-token-wrong-token" }));
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({ error: "invalid_token" });
    expect(await count("workspaces")).toBe(0);
  });

  it("leaves nothing behind when the mapping fails", async () => {
    const broken = () => {
      const budget = ynabFixture();
      const line = budget.subtransactions.find((s) => s.id === "s-2");
      if (line) line.amount = -19_000;
      return budget;
    };
    const { owner } = await setup(fakeYnab({ budget: broken }));
    const res = await owner.post("/ynab/import", importBody());
    expect(res.status).toBe(422);
    expect(await json(res)).toMatchObject({ error: "import_failed", code: "split_mismatch" });
    for (const table of ["workspaces", "accounts", "categories", "transactions", "payees"]) {
      expect(await count(table), table).toBe(0);
    }
  });

  it("leaves nothing behind when a database error happens half-way", async () => {
    const { owner } = await setup();
    await database.client.exec(
      "create function fail_on_payee() returns trigger as $$ begin raise exception 'boom'; end $$ language plpgsql",
    );
    await database.client.exec(
      "create trigger fail_payee before insert on payees for each row execute function fail_on_payee()",
    );
    try {
      const res = await owner.post("/ynab/import", importBody());
      expect(res.status).toBe(500);
    } finally {
      await database.client.exec(
        "drop trigger fail_payee on payees; drop function fail_on_payee()",
      );
    }
    for (const table of [
      "workspaces",
      "accounts",
      "categories",
      "transactions",
      "workspace_members",
    ]) {
      expect(await count(table), table).toBe(0);
    }
  });

  it("fails when the balances don't match YNAB's", async () => {
    const broken = () => {
      const budget = ynabFixture();
      const a = budget.accounts.find((x) => x.name === "Bargeld");
      if (a) a.balance += 1000;
      return budget;
    };
    const { owner } = await setup(fakeYnab({ budget: broken }));
    const res = await owner.post("/ynab/import", importBody());
    expect(res.status).toBe(422);
    expect(await json(res)).toMatchObject({ code: "balance_mismatch" });
    expect(await count("workspaces")).toBe(0);
  });

  it("refuses amounts that don't convert exactly", async () => {
    const broken = () => {
      const budget = ynabFixture();
      const t = budget.transactions.find((x) => x.id === "t-sav-out");
      if (t) t.amount = -500_005;
      return budget;
    };
    const { owner } = await setup(fakeYnab({ budget: broken }));
    const res = await owner.post("/ynab/import", importBody());
    expect(res.status).toBe(422);
    expect(await json(res)).toMatchObject({ code: "amount_not_exact" });
  });

  it("imports a budget big enough to need several batches", async () => {
    const big = () => {
      const budget = ynabFixture();
      const cashBalance = budget.accounts.find((a) => a.id === "acc-cash");
      for (let i = 0; i < 2500; i++) {
        budget.transactions.push({
          id: `bulk-${i}`,
          date: "2026-10-01",
          amount: -1000,
          memo: null,
          cleared: "cleared",
          approved: true,
          account_id: "acc-cash",
          payee_id: null,
          category_id: "cat-food",
          transfer_account_id: null,
          transfer_transaction_id: null,
          deleted: false,
        });
      }
      if (cashBalance) cashBalance.balance -= 2_500_000;
      return budget;
    };
    const { owner } = await setup(fakeYnab({ budget: big }));
    const { report } = await doImport(owner);
    expect(report.counts.transactions).toBe(27 + 2500);
    expect(await count("transactions")).toBe(2527);
  });
});
