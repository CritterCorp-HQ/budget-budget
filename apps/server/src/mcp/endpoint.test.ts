import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestApp, createTestDatabase } from "../test/harness.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

// biome-ignore lint/suspicious/noExplicitAny: test helper reading loosely typed JSON-RPC results
const json = async <T = Record<string, any>>(res: Response) => (await res.json()) as T;
const env = { incoming: { socket: { remoteAddress: "127.0.0.1" } } };

async function world() {
  const { app, client } = createTestApp(database.db, { today: () => "2026-12-11" });
  const olga = client();
  await olga.signUp("olga@example.com", "Olga");
  const budget = await json<{ id: string }>(
    await olga.post("/workspaces", { name: "Household", currency: "EUR" }),
  );
  const other = await json<{ id: string }>(
    await olga.post("/workspaces", { name: "Club", currency: "EUR" }),
  );
  const token = async (budgetIds: string[], scope: "read" | "write" = "read") =>
    (
      await json<{ token: string }>(
        await olga.post("/account/tokens", { name: "mcp", scope, workspaceIds: budgetIds }),
      )
    ).token;

  let nextId = 1;
  /** One JSON-RPC call to /mcp as a client would send it. */
  const rpc = (bearer: string | null, method: string, params?: unknown) =>
    app.request(
      "/mcp",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(bearer && { authorization: `Bearer ${bearer}` }),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
      },
      env,
    );
  const callTool = async (bearer: string, name: string, args: Record<string, unknown> = {}) => {
    const res = await rpc(bearer, "tools/call", { name, arguments: args });
    expect(res.status).toBe(200);
    const body = await json<{ result: { isError?: boolean; content: { text: string }[] } }>(res);
    const text = body.result.content[0]?.text ?? "";
    return {
      isError: body.result.isError === true,
      text,
      data: body.result.isError ? null : JSON.parse(text),
    };
  };
  return { app, olga, budget: budget.id, other: other.id, token, rpc, callTool };
}

/** A category with an expense and an income, in a checking account. */
async function seed(olga: Awaited<ReturnType<typeof world>>["olga"], budgetId: string) {
  const account = await json<{ id: string }>(
    await olga.post(`/workspaces/${budgetId}/accounts`, { name: "Checking", type: "checking" }),
  );
  await olga.post(`/workspaces/${budgetId}/category-groups`, { name: "Everyday" });
  const cats = await json<{ groups: { id: string }[] }>(
    await olga.get(`/workspaces/${budgetId}/categories`),
  );
  const groupId = cats.groups[0]?.id;
  const created = await json<{ groups: { categories: { id: string; name: string }[] }[] }>(
    await olga.post(`/workspaces/${budgetId}/categories`, { groupId, name: "Groceries" }),
  );
  const groceries = created.groups[0]?.categories.find((c) => c.name === "Groceries") ?? { id: "" };
  for (const [date, amount, payee] of [
    ["2026-10-05", -4250, "Edeka"],
    ["2026-11-12", -1999, "Rewe"],
    ["2026-12-01", -800, "Bakery"],
  ] as const) {
    const res = await olga.post(`/workspaces/${budgetId}/transactions`, {
      accountId: account.id,
      date,
      amount,
      payeeName: payee,
      categoryId: groceries.id,
    });
    expect(res.status).toBe(201);
  }
  return { accountId: account.id, categoryId: groceries.id };
}

describe("authentication", () => {
  it("answers 401 without a token, and with a wrong one", async () => {
    const { rpc } = await world();
    const none = await rpc(null, "tools/list");
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toContain("Bearer");
    expect((await rpc("bb_wrong", "tools/list")).status).toBe(401);
  });

  it("works with a revoked token no longer", async () => {
    const { rpc, token, olga } = await world();
    const bearer = await token([
      (await olga.get("/workspaces").then(json<{ id: string }[]>))[0]?.id ?? "",
    ]);
    expect((await rpc(bearer, "tools/list")).status).toBe(200);
    const [row] = await json<{ id: string }[]>(await olga.get("/account/tokens"));
    await olga.delete(`/account/tokens/${row?.id}`);
    expect((await rpc(bearer, "tools/list")).status).toBe(401);
  });
});

describe("tools", () => {
  it("lists the read-only tools with descriptions", async () => {
    const { rpc, token, budget } = await world();
    const res = await rpc(await token([budget]), "tools/list");
    const { result } = await json<{
      result: {
        tools: { name: string; description: string; annotations: { readOnlyHint: boolean } }[];
      };
    }>(res);
    expect(result.tools.map((t) => t.name).sort()).toEqual([
      "get_month_summary",
      "income_vs_expense",
      "list_accounts",
      "list_budgets",
      "list_categories",
      "net_worth",
      "query_transactions",
      "runway_report",
      "spending_by_category",
    ]);
    for (const tool of result.tools) {
      expect(tool.description.length).toBeGreaterThan(40);
      expect(tool.annotations.readOnlyHint).toBe(true);
    }
  });

  it("shows only the budgets of the token", async () => {
    const { callTool, token, budget, other } = await world();
    const bearer = await token([budget]);
    const { data } = await callTool(bearer, "list_budgets");
    expect(data.budgets.map((b: { id: string }) => b.id)).toEqual([budget]);
    const denied = await callTool(bearer, "list_categories", { budgetId: other });
    expect(denied.isError).toBe(true);
    expect(denied.text).toMatch(/not found/i);
  });

  it("answers accounts with formatted amounts next to minor units", async () => {
    const { callTool, token, budget, olga } = await world();
    const { accountId } = await seed(olga, budget);
    const { data } = await callTool(await token([budget]), "list_accounts", { budgetId: budget });
    const account = data.accounts.find((a: { id: string }) => a.id === accountId);
    expect(account.balance).toBe(-7049);
    expect(account.balanceFormatted).toMatch(/70\.49/);
    expect(account.balanceFormatted).toContain("€");
  });

  it("filters transactions by date, category and text, and says when there are more", async () => {
    const { callTool, token, budget, olga } = await world();
    const { categoryId } = await seed(olga, budget);
    const bearer = await token([budget]);

    const all = await callTool(bearer, "query_transactions", { budgetId: budget });
    expect(all.data.transactions).toHaveLength(3);
    expect(all.data.transactions[0].payeeName).toBe("Bakery");
    expect(all.data.hasMore).toBe(false);

    const range = await callTool(bearer, "query_transactions", {
      budgetId: budget,
      from: "2026-11-01",
      to: "2026-11-30",
      categoryId,
    });
    expect(range.data.transactions.map((t: { payeeName: string }) => t.payeeName)).toEqual([
      "Rewe",
    ]);
    expect(range.data.transactions[0].amountFormatted).toContain("19.99");

    const text = await callTool(bearer, "query_transactions", {
      budgetId: budget,
      search: "edeka",
    });
    expect(text.data.transactions).toHaveLength(1);

    const limited = await callTool(bearer, "query_transactions", { budgetId: budget, limit: 2 });
    expect(limited.data.transactions).toHaveLength(2);
    expect(limited.data.hasMore).toBe(true);
  });

  it("reports spending by category and income versus expense", async () => {
    const { callTool, token, budget, olga } = await world();
    const { categoryId } = await seed(olga, budget);
    const bearer = await token([budget]);

    const spending = await callTool(bearer, "spending_by_category", {
      budgetId: budget,
      from: "2026-10",
      to: "2026-12",
      categoryIds: [categoryId],
    });
    expect(spending.data.categories[0]).toMatchObject({ name: "Groceries", total: 7049 });
    expect(spending.data.categories[0].totalFormatted).toContain("70.49");
    expect(spending.data.categories[0].perMonth).toEqual([4250, 1999, 800]);

    const flow = await callTool(bearer, "income_vs_expense", {
      budgetId: budget,
      from: "2026-10",
      to: "2026-12",
    });
    expect(flow.data.expense.total).toBe(7049);

    const summary = await callTool(bearer, "get_month_summary", {
      budgetId: budget,
      month: "2026-11",
    });
    expect(summary.data.activity).toBe(-1999);
    expect(summary.data.readyToAssignFormatted).toContain("€");

    const worth = await callTool(bearer, "net_worth", {
      budgetId: budget,
      from: "2026-10",
      to: "2026-12",
    });
    expect(worth.data.current.net).toBe(-7049);

    // Only spending, so the available money is negative: 0 days.
    const runway = await callTool(bearer, "runway_report", {
      budgetId: budget,
      from: "2026-11",
      to: "2026-12",
    });
    expect(runway.data.points.map((p: { days: number | null }) => p.days)).toEqual([0, 0]);
    expect(runway.data.current).toMatchObject({
      date: "2026-12-11",
      available: -7049,
      availableFormatted: expect.stringContaining("€"),
    });
    expect(runway.data.current.averageSpendingFormatted).toContain("€");
  });

  it("rejects invalid input instead of guessing", async () => {
    const { rpc, token, budget } = await world();
    const res = await rpc(await token([budget]), "tools/call", {
      name: "get_month_summary",
      arguments: { budgetId: budget, month: "December" },
    });
    const body = await json<{ result?: { isError?: boolean }; error?: unknown }>(res);
    expect(body.result?.isError === true || body.error !== undefined).toBe(true);
  });
});
