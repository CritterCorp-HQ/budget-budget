import { describe, expect, it, vi } from "vitest";
import { ynabFixture } from "../../ynab/fixture.ts";
import { YnabClient, YnabError } from "./client.ts";

const ok = (body: unknown, status = 200) => Response.json(body, { status });
const TOKEN = "secret-token-1234567890";

function client(fetch: typeof globalThis.fetch, timeoutMs?: number) {
  return new YnabClient(TOKEN, { fetch, ...(timeoutMs ? { timeoutMs } : {}) });
}

async function failure(promise: Promise<unknown>): Promise<YnabError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof YnabError) return error;
    throw error;
  }
  throw new Error("expected a YnabError");
}

describe("YnabClient", () => {
  it("lists budgets with the token as bearer", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      ok({
        data: { plans: [{ id: "a", name: "Haushalt", currency_format: { iso_code: "EUR" } }] },
      }),
    );
    expect(await client(fetch).listBudgets()).toEqual([
      { id: "a", name: "Haushalt", currency_format: { iso_code: "EUR" } },
    ]);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(String(url)).toBe("https://api.ynab.com/v1/plans");
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  it("falls back to the old /workspaces paths", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (input) =>
      String(input).endsWith("/plans")
        ? ok({ error: { id: "404" } }, 404)
        : ok({ data: { budgets: [{ id: "a", name: "Old" }] } }),
    );
    expect((await client(fetch).listBudgets()).map((b) => b.name)).toEqual(["Old"]);
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
      "https://api.ynab.com/v1/plans",
      "https://api.ynab.com/v1/workspaces",
    ]);
  });

  it("returns no budgets if YNAB has none", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => ok({ error: {} }, 404));
    expect(await client(fetch).listBudgets()).toEqual([]);
  });

  it("fetches the full export with one request", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      ok({ data: { plan: ynabFixture(), server_knowledge: 5 } }),
    );
    const budget = await client(fetch).getBudget("abc/def");
    expect(budget.accounts).toHaveLength(8);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0]?.[0])).toBe("https://api.ynab.com/v1/plans/abc%2Fdef");
  });

  it("reads the legacy `budget` key too", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      ok({ data: { budget: ynabFixture() } }),
    );
    expect((await client(fetch).getBudget("x")).name).toBe("Haushalt (YNAB)");
  });

  it.each([
    [401, "unauthorized"],
    [403, "forbidden"],
    [404, "not_found"],
    [429, "rate_limited"],
    [500, "unavailable"],
    [503, "unavailable"],
  ] as const)("maps HTTP %i to %s", async (status, kind) => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      ok({ error: { id: String(status), detail: "Nope" } }, status),
    );
    const error = await failure(client(fetch).getBudget("x"));
    expect(error.kind).toBe(kind);
    expect(error.status).toBe(status);
    expect(error.detail).toBe("Nope");
    expect(error.message).not.toContain(TOKEN);
  });

  it("reports network errors and timeouts without leaking the cause", async () => {
    const broken = vi.fn<typeof globalThis.fetch>(async () => {
      throw new TypeError(`fetch failed (Authorization: Bearer ${TOKEN})`);
    });
    const error = await failure(client(broken).listBudgets());
    expect(error.kind).toBe("unavailable");
    expect(JSON.stringify([error.message, error.detail, error.cause])).not.toContain(TOKEN);

    const hanging = vi.fn<typeof globalThis.fetch>(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("t", "TimeoutError")),
          );
        }),
    );
    expect((await failure(client(hanging, 20).getBudget("x"))).kind).toBe("unavailable");
  });

  it("rejects a response that isn't a budget", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => ok({ data: { plan: { id: "x" } } }));
    const error = await failure(client(fetch).getBudget("x"));
    expect(error.kind).toBe("bad_response");
    const notJson = vi.fn<typeof globalThis.fetch>(async () => new Response("<html>"));
    expect((await failure(client(notJson).getBudget("x"))).kind).toBe("bad_response");
  });
});
