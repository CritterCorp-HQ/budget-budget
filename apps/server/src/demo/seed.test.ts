import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createTestApp, createTestDatabase, TEST_SETUP_TOKEN } from "../test/harness.ts";
import { demoDataset } from "./dataset.ts";
import { seedDemo } from "./seed.ts";

const TODAY = "2026-08-12";

describe("demo data set", () => {
  it("is the same every time for the same day", () => {
    expect(demoDataset({ today: TODAY })).toEqual(demoDataset({ today: TODAY }));
  });
});

describe("seedDemo", () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;

  beforeEach(async () => {
    database ??= await createTestDatabase();
    await database.reset();
  });
  afterAll(() => database?.close());

  it("loads the data set through the API", async () => {
    const { client } = createTestApp(database.db, { today: () => TODAY });
    const dataset = demoDataset({ today: TODAY });
    // Explicit: the test app shares workspaces, whatever mode the app is in.
    expect(
      await seedDemo({
        setupToken: TEST_SETUP_TOKEN,
        db: database.db,
        client,
        dataset,
        today: TODAY,
        singlePerson: false,
      }),
    ).toEqual({ workspaces: 2 });

    const owner = client();
    await owner.post("/auth/sign-in/email", dataset.owner);
    const workspaces = (await (await owner.get("/workspaces")).json()) as {
      id: string;
      name: string;
    }[];
    expect(workspaces.map((w) => w.name)).toEqual([dataset.main.name, dataset.second.name]);
    const main = workspaces[0];
    if (!main) throw new Error("no main workspace");

    const members = (await (await owner.get(`/workspaces/${main.id}/members`)).json()) as unknown[];
    expect(members).toHaveLength(2);
    const invitations = (await (
      await owner.get(`/workspaces/${main.id}/invitations`)
    ).json()) as unknown[];
    expect(invitations).toHaveLength(1);
  });

  it("loads only the owner and the main workspace in single-person mode", async () => {
    const { client } = createTestApp(database.db, { today: () => TODAY, singlePerson: true });
    const dataset = demoDataset({ today: TODAY });
    expect(
      await seedDemo({
        setupToken: TEST_SETUP_TOKEN,
        db: database.db,
        client,
        dataset,
        today: TODAY,
        singlePerson: true,
      }),
    ).toEqual({ workspaces: 1 });

    const owner = client();
    await owner.post("/auth/sign-in/email", dataset.owner);
    const me = (await (await owner.get("/me")).json()) as { workspaces: { name: string }[] };
    expect(me.workspaces.map((w) => w.name)).toEqual([dataset.main.name]);
  });
});
