/** Price indexes of the inflation comparison (ADR 0102), with invented IMF answers. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { priceIndex, priceSeries } from "../db/schema.ts";
import { fetchSeries, parseCsv, periodMonth } from "../integrations/imf/client.ts";
import { createTestApp, createTestDatabase } from "../test/harness.ts";
import { refreshOverview, refreshRegion } from "./fetch.ts";
import { inProcessInflationRunner } from "./runner.ts";
import { wantedRegions } from "./store.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

const TODAY = "2026-10-12";
const today = () => TODAY;
const json = async <T = Record<string, unknown>>(res: Response) => (await res.json()) as T;

type Row = [code: string, period: string, value: number];

/** The IMF's CSV, reduced to the columns read, with the multi-line text they quote. */
const csv = (rows: Row[]) =>
  [
    "DATAFLOW,COUNTRY,TIME_PERIOD,OBS_VALUE,FULL_DESCRIPTION",
    ...rows.map(([code, period, value]) => `X,${code},${period},${value},"Prices, ""all""\nitems"`),
  ].join("\r\n");

/** Monthly values from `first` on, one per month, rising by 0.2 %. */
function monthly(code: string, first: string, count: number): Row[] {
  const [year = 0, month = 1] = first.split("-").map(Number);
  return Array.from({ length: count }, (_, i) => {
    const n = year * 12 + month - 1 + i;
    const period = `${Math.floor(n / 12)}-M${String((n % 12) + 1).padStart(2, "0")}`;
    return [code, period, 100 * 1.002 ** i] as Row;
  });
}

/** A fake IMF: the answer by the key in the URL, an empty one for anything else. */
function imf(answers: Record<string, Row[] | number>) {
  const requests: string[] = [];
  const fetch: typeof globalThis.fetch = async (input) => {
    const url = String(input);
    requests.push(url);
    const key = Object.keys(answers).find((k) => url.includes(k));
    const answer = key ? answers[key] : [];
    return typeof answer === "number"
      ? new Response("broken", { status: answer })
      : new Response(csv(answer ?? []));
  };
  return { fetch, requests };
}

const overview = {
  "/.CPI._T.IX.M?": [
    ["DEU", "2026-M09", 126],
    ["AUS", "2026-M09", 110],
    ["OLD", "2024-M01", 90],
  ] as Row[],
  "/.CPI._T.IX.Q?": [
    ["AUS", "2026-Q3", 111],
    ["NZL", "2026-Q2", 134],
  ] as Row[],
};

const stored = async (code: string) =>
  (await database.db.select().from(priceIndex)).filter((r) => r.code === code);

describe("IMF client", () => {
  it("reads quoted CSV and takes a quarter as its middle month", () => {
    expect(parseCsv('a,b\n"x,""y""\nz",2\n')).toEqual([
      ["a", "b"],
      ['x,"y"\nz', "2"],
    ]);
    expect(periodMonth("2026-M09")).toBe("2026-09");
    expect(periodMonth("2026-Q1")).toBe("2026-02");
    expect(periodMonth("2026-Q4")).toBe("2026-11");
    expect(periodMonth("2026")).toBeNull();
  });

  it("takes a zero as a missing value", async () => {
    const source = imf({
      "NZL.CPI": [
        ["NZL", "1914-Q2", 1.3],
        ["NZL", "1914-Q3", 0],
      ],
    });
    expect(await fetchSeries(source.fetch, "NZL", "Q")).toHaveLength(1);
  });

  it("asks the dataset of the region", async () => {
    const source = imf({});
    for (const region of ["DEU", "G163", "G001", "U150"]) {
      await fetchSeries(source.fetch, region, "M");
    }
    expect(source.requests.map((url) => url.split("/data/")[1])).toEqual([
      "CPI/DEU.CPI._T.IX.M",
      "CPI/G163.HICP._T.IX.M",
      "CPI_WCA/G001.CPI._T.IX.M",
      "CPI_WCA/U150.CPI._T.IX.M",
    ]);
  });
});

describe("fetching", () => {
  const deps = (source: ReturnType<typeof imf>) => ({
    db: database.db,
    fetch: source.fetch,
    today,
  });

  it("replaces the whole series", async () => {
    const source = imf({ ...overview, "DEU.CPI": monthly("DEU", "2026-01", 9) });
    await refreshRegion(deps(source), "DEU");
    expect(await stored("DEU")).toHaveLength(9);
    const revised = imf({ "DEU.CPI": monthly("DEU", "2025-12", 10) });
    await refreshRegion(deps(revised), "DEU");
    expect(await stored("DEU")).toHaveLength(10);
  });

  it("keeps the stored values on an empty, implausible or failed answer", async () => {
    await refreshRegion(
      deps(imf({ ...overview, "DEU.CPI": monthly("DEU", "2025-01", 20) })),
      "DEU",
    );
    for (const broken of [{}, { "DEU.CPI": monthly("DEU", "2026-08", 2) }, { "DEU.CPI": 500 }]) {
      await expect(refreshRegion(deps(imf(broken)), "DEU")).rejects.toThrow();
      expect(await stored("DEU")).toHaveLength(20);
    }
    const [series] = await database.db.select().from(priceSeries);
    expect(series?.failedAt).not.toBeNull();
  });

  it("uses the series that reaches further back, never both", async () => {
    const source = imf({
      ...overview,
      "AUS.CPI._T.IX.M": monthly("AUS", "2024-04", 30),
      "AUS.CPI._T.IX.Q": [
        ["AUS", "1948-Q3", 3],
        ["AUS", "2026-Q3", 111],
      ],
    });
    await refreshOverview(deps(source));
    await refreshRegion(deps(source), "AUS");
    expect((await stored("AUS")).map((r) => r.month).sort()).toEqual(["1948-08-01", "2026-08-01"]);
  });
});

/** An owner with a depot holding 10.000 € since 2025-01-01, and the app's fake IMF. */
async function world(answers: Record<string, Row[] | number> = {}) {
  const source = imf({ ...overview, ...answers });
  const runner = inProcessInflationRunner(
    { db: database.db, fetch: source.fetch, today },
    { delays: [] },
  );
  const { client } = createTestApp(database.db, { today, deps: { inflation: runner } });
  const owner = client();
  await owner.signUp("owner@example.com", "Olga");
  const { id } = await json<{ id: string }>(await owner.post("/workspaces", { name: "Home" }));
  const base = `/workspaces/${id}`;
  const depot = await json<{ id: string }>(
    await owner.post(`${base}/accounts`, {
      name: "Depot",
      type: "investment",
      startingBalance: { amount: 1_000_000, date: "2025-01-01" },
    }),
  );
  const view = async () =>
    json<{
      inflation: {
        region: string | null;
        status: string;
        latestMonth: string | null;
        olderThanData: boolean;
      };
      realReturn: { rate: number; inflation: number } | null;
    }>(await owner.get(`${base}/accounts/${depot.id}/investment`));
  return { owner, base, source, runner, view };
}

describe("inflation of a budget", () => {
  it("fetches the default region when first needed and compares the return", async () => {
    const w = await world({ "DEU.CPI": monthly("DEU", "2024-01", 33) });
    expect((await w.view()).inflation).toMatchObject({ region: "DEU", status: "loading" });
    await w.runner.idle();
    const view = await w.view();
    expect(view.inflation).toMatchObject({
      status: "ok",
      latestMonth: "2026-09",
      olderThanData: false,
    });
    // Nothing earned, so the real return is the loss of purchasing power.
    expect(view.realReturn?.rate).toBeLessThan(0);
    expect(view.realReturn?.inflation).toBeGreaterThan(2_000_000);
    expect(await wantedRegions(database.db)).toEqual(["DEU"]);
  });

  it("gives no real return for an account older than the data", async () => {
    const w = await world({ "DEU.CPI": monthly("DEU", "2025-06", 16) });
    await w.view();
    await w.runner.idle();
    const view = await w.view();
    expect(view.inflation.olderThanData).toBe(true);
    expect(view.realReturn).toBeNull();
  });

  it("says when loading failed and tries again on request", async () => {
    const w = await world({ "DEU.CPI": 503 });
    await w.view();
    await w.runner.idle();
    expect((await w.view()).inflation.status).toBe("failed");
    const before = w.source.requests.length;
    expect((await w.owner.post(`${w.base}/budget-settings/inflation/retry`, {})).status).toBe(202);
    await w.runner.idle();
    expect(w.source.requests.length).toBeGreaterThan(before);
  });

  it("leaves an outdated series out of the comparison", async () => {
    const w = await world({ "DEU.CPI": monthly("DEU", "2024-01", 20) });
    await w.view();
    await w.runner.idle();
    expect(await w.view()).toMatchObject({ inflation: { status: "outdated" }, realReturn: null });
  });

  it("offers countries with recent values, suggestions and a choice of region", async () => {
    const w = await world({ "DEU.CPI": monthly("DEU", "2015-01", 141) });
    const options = () =>
      w.owner.get(`${w.base}/inflation`).then((res) =>
        json<{
          region: string | null;
          countries: { code: string }[];
          suggestions: { months: number; rate: number }[];
        }>(res),
      );
    await options();
    await w.view();
    await w.runner.idle();
    const data = await options();
    expect(data.countries.map((c) => c.code)).toEqual(["AUS", "DEU", "NZL"]);
    expect(data.suggestions).toEqual([
      { months: 12, rate: 2_400_000 },
      { months: 120, rate: 2_400_000 },
    ]);

    const patch = (region: string | null) =>
      w.owner.patch(`${w.base}/budget-settings/inflation`, { region });
    expect((await patch("OLD")).status).toBe(400);
    expect((await patch("NZL")).status).toBe(200);
    expect((await patch(null)).status).toBe(200);
    expect((await w.view()).inflation).toMatchObject({ region: null, status: "none" });
  });

  it("starts euro budgets with Germany and others without a region", async () => {
    const w = await world();
    const settings = `${w.base}/budget-settings`;
    expect(await json(await w.owner.get(settings))).toMatchObject({ inflationRegion: "DEU" });
    const other = await json<{ id: string }>(await w.owner.post("/workspaces", { name: "Trip" }));
    const url = `/workspaces/${other.id}/budget-settings`;
    expect(await json(await w.owner.patch(url, { currency: "CHF" }))).toMatchObject({
      inflationRegion: null,
    });
    expect(await json(await w.owner.patch(url, { currency: "EUR" }))).toMatchObject({
      inflationRegion: "DEU",
    });
  });

  it("keeps using stored values when fetching is off", async () => {
    await refreshRegion(
      {
        db: database.db,
        fetch: imf({ ...overview, "DEU.CPI": monthly("DEU", "2024-01", 33) }).fetch,
        today,
      },
      "DEU",
    );
    // The default app of the tests does not fetch.
    const { client } = createTestApp(database.db, { today });
    const owner = client();
    await owner.signUp("owner@example.com", "Olga");
    const { id } = await json<{ id: string }>(await owner.post("/workspaces", { name: "Home" }));
    expect(await json(await owner.get(`/workspaces/${id}/inflation`))).toMatchObject({
      status: "ok",
      choosable: true,
      countriesLoading: false,
    });
  });
});
