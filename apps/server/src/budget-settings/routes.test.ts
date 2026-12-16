import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestApp, createTestDatabase } from "../test/harness.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

const json = async <T = Record<string, unknown>>(res: Response) => (await res.json()) as T;

describe("budget settings", () => {
  it("are read by every member and start with the default currency", async () => {
    const { client } = createTestApp(database.db);
    const owner = client();
    await owner.signUp("owner@example.com", "Olga");
    const created = await json<{ id: string }>(await owner.post("/workspaces", { name: "Home" }));
    const res = await owner.get(`/workspaces/${created.id}/budget-settings`);
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ currency: "EUR", method: "zero_based_envelope" });
  });

  it("lets the owner change the currency as long as there is no account", async () => {
    const { client } = createTestApp(database.db);
    const owner = client();
    await owner.signUp("owner@example.com", "Olga");
    const created = await json<{ id: string }>(await owner.post("/workspaces", { name: "Home" }));
    const url = `/workspaces/${created.id}/budget-settings`;

    expect(await json(await owner.patch(url, { currency: "chf" }))).toMatchObject({
      currency: "CHF",
    });
    expect((await owner.patch(url, { currency: "EURO" })).status).toBe(400);

    const account = await owner.post(`/workspaces/${created.id}/accounts`, {
      name: "Checking",
      type: "checking",
    });
    expect(account.status).toBe(201);
    const refused = await owner.patch(url, { currency: "USD" });
    expect(refused.status).toBe(409);
    expect(await json(refused)).toEqual({ error: "has_accounts" });
    expect(await json(await owner.get(url))).toMatchObject({ currency: "CHF" });
  });
});
