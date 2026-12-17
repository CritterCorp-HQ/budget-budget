import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createTestApp, createTestDatabase, TEST_SETUP_TOKEN } from "../test/harness.ts";
import { addDays, demoDataset } from "./dataset.ts";
import { seedDemo } from "./seed.ts";

const TODAY = "2026-08-12";

describe("demo data set", () => {
  const dataset = demoDataset({ today: TODAY });
  const { household } = dataset;

  it("is the same every time for the same day", () => {
    expect(demoDataset({ today: TODAY })).toEqual(dataset);
  });

  it("has a long history and nothing in the future", () => {
    expect(household.transactions.length).toBeGreaterThan(1500);
    for (const t of household.transactions) {
      expect(t.date >= household.start && t.date <= TODAY).toBe(true);
    }
    for (const s of household.schedules) expect(s.date > TODAY).toBe(true);
  });

  it("never takes more cash out of the wallet than is in it", () => {
    let cash = household.accounts.find((a) => a.key === "cash")?.startingBalance ?? 0;
    const byDate = [...household.transactions].sort((a, b) => a.date.localeCompare(b.date));
    for (const date of new Set(byDate.map((t) => t.date))) {
      for (const t of byDate.filter((x) => x.date === date)) {
        if (t.account === "cash") cash += t.amount;
        if (t.transfer === "cash") cash -= t.amount;
      }
      expect(cash, date).toBeGreaterThanOrEqual(0);
    }
  });

  it("splits add up to their transaction", () => {
    for (const t of household.transactions.filter((x) => x.splits)) {
      expect(t.splits?.reduce((sum, line) => sum + line.amount, 0)).toBe(t.amount);
    }
  });

  it("has a few days of imports waiting for review", () => {
    const imported = household.transactions.filter((t) => t.imported);
    expect(imported.length).toBeGreaterThan(3);
    for (const t of imported) expect(t.date >= addDays(TODAY, -5)).toBe(true);
  });
});

describe("seedDemo", () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;

  beforeEach(async () => {
    database ??= await createTestDatabase();
    await database.reset();
  });
  afterAll(() => database?.close());

  it("loads a short history through the API", { timeout: 120_000 }, async () => {
    const { client } = createTestApp(database.db, { today: () => TODAY });
    const dataset = demoDataset({ today: TODAY, months: 2 });
    const summary = await seedDemo({
      setupToken: TEST_SETUP_TOKEN,
      db: database.db,
      client,
      dataset,
      today: TODAY,
    });
    expect(summary.toReview).toBeGreaterThan(3);

    const owner = client();
    await owner.post("/auth/sign-in/email", dataset.owner);
    const workspaces = (await (await owner.get("/workspaces")).json()) as {
      id: string;
      name: string;
    }[];
    const household = workspaces.find((b) => b.name === "Haushalt");
    expect(workspaces).toHaveLength(2);
    if (!household) throw new Error("no household budget");

    const month = (await (
      await owner.get(`/workspaces/${household.id}/months/2026-08`)
    ).json()) as {
      readyToAssign: number;
    };
    expect(month.readyToAssign).toBe(dataset.household.keep["2026-08"]);

    const review = (await (
      await owner.get(`/workspaces/${household.id}/transactions?review=true`)
    ).json()) as { transactions: unknown[] };
    expect(review.transactions).toHaveLength(summary.toReview);

    const { accounts } = (await (
      await owner.get(`/workspaces/${household.id}/accounts?includeClosed=true`)
    ).json()) as { accounts: { id: string; name: string; closedAt: string | null }[] };
    expect(accounts.find((a) => a.name === "Altes Sparbuch")?.closedAt).not.toBeNull();

    // The car loan has its terms, paid off from the monthly schedule into it.
    const loan = accounts.find((a) => a.name === "Autokredit");
    const view = (await (
      await owner.get(`/workspaces/${household.id}/accounts/${loan?.id}/loan`)
    ).json()) as {
      terms: { interestRate: number; paymentMode: string };
      schedules: { total: number };
    };
    expect(view.terms).toMatchObject({ interestRate: 4_900_000, paymentMode: "schedules" });
    expect(view.schedules.total).toBe(28_900);

    // The ETF depot has an expected return and a plan target.
    const depot = accounts.find((a) => a.name === "ETF-Depot");
    const investment = (await (
      await owner.get(`/workspaces/${household.id}/accounts/${depot?.id}/investment`)
    ).json()) as { terms: { expectedReturn: number; targetKind: string } };
    expect(investment.terms).toMatchObject({ expectedReturn: 6_000_000, targetKind: "amount" });

    const members = (await (
      await owner.get(`/workspaces/${household.id}/members`)
    ).json()) as unknown[];
    expect(members).toHaveLength(2);
  });
});
