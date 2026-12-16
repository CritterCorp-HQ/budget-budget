import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { categories, categoryGroups } from "../db/schema.ts";
import { createTestApp, createTestDatabase } from "../test/harness.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

describe("listing categories", () => {
  it("returns groups in order with their categories and the income category apart", async () => {
    const { client } = createTestApp(database.db);
    const owner = client();
    await owner.signUp("owner@example.com");
    const budget = (await (await owner.post("/workspaces", { name: "Home" })).json()) as {
      id: string;
    };
    const [fixed, daily] = await database.db
      .insert(categoryGroups)
      .values([
        { workspaceId: budget.id, name: "Fixkosten", sortOrder: 1 },
        { workspaceId: budget.id, name: "Alltag", sortOrder: 0 },
      ])
      .returning({ id: categoryGroups.id });
    await database.db.insert(categories).values([
      { workspaceId: budget.id, groupId: fixed?.id, name: "Miete" },
      { workspaceId: budget.id, groupId: daily?.id, name: "Lebensmittel", sortOrder: 1 },
      { workspaceId: budget.id, groupId: daily?.id, name: "Tanken", sortOrder: 0, hidden: true },
    ]);

    const res = await owner.get(`/workspaces/${budget.id}/categories`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      income: { id: expect.any(String), name: "Ready to Assign" },
      groups: [
        {
          id: daily?.id,
          name: "Alltag",
          sortOrder: 0,
          hidden: false,
          categories: [
            {
              id: expect.any(String),
              name: "Tanken",
              icon: null,
              sortOrder: 0,
              hidden: true,
              paymentAccountId: null,
              debtAccountId: null,
            },
            {
              id: expect.any(String),
              name: "Lebensmittel",
              icon: null,
              sortOrder: 1,
              hidden: false,
              paymentAccountId: null,
              debtAccountId: null,
            },
          ],
        },
        {
          id: fixed?.id,
          name: "Fixkosten",
          sortOrder: 1,
          hidden: false,
          categories: [
            {
              id: expect.any(String),
              name: "Miete",
              icon: null,
              sortOrder: 0,
              hidden: false,
              paymentAccountId: null,
              debtAccountId: null,
            },
          ],
        },
      ],
    });
  });

  it("is only visible to members", async () => {
    const { client } = createTestApp(database.db);
    const owner = client();
    await owner.signUp("owner@example.com");
    const budget = (await (await owner.post("/workspaces", { name: "Home" })).json()) as {
      id: string;
    };
    expect((await client().get(`/workspaces/${budget.id}/categories`)).status).toBe(401);
  });
});
