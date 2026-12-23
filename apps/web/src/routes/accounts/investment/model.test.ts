import { aggregateInvestment, projectInvestment } from "@budget-budget/core";
import { describe, expect, it } from "vitest";
import {
  chartPoints,
  monthlySavings,
  nextSavingsDate,
  planTarget,
  projectionInput,
  realHistory,
  usedReturn,
  usedVolatility,
  withdrawalStart,
} from "./model.ts";
import type { InvestmentView } from "./queries.ts";

const view = (overrides: Partial<InvestmentView> = {}): InvestmentView => ({
  today: "2026-10-12",
  closed: false,
  bankLinked: false,
  balance: 1_100_000,
  contributed: 1_000_000,
  months: [
    { month: "2026-08", contributed: 1_000_000, balance: 1_050_000 },
    { month: "2026-09", contributed: 1_000_000, balance: 1_080_000 },
    { month: "2026-10", contributed: 1_000_000, balance: 1_100_000 },
  ],
  historicalReturn: 4_000_000,
  historicalVolatility: null,
  contributions: [{ date: "2026-08-01", amount: 1_000_000 }],
  expectedInflation: 2_000_000,
  inflation: {
    region: null,
    status: "none",
    latestMonth: null,
    index: [],
    dataStart: null,
    olderThanData: false,
  },
  realReturn: null,
  accruedFrom: "2026-10-01",
  terms: null,
  withdrawalPlan: null,
  schedules: { monthly: [], total: 0, day: null, otherCount: 0 },
  ...overrides,
});

const terms = (overrides: Record<string, unknown> = {}) =>
  ({
    expectedReturn: 6_000_000,
    expectedVolatility: null,
    bookingFrequency: "monthly",
    bookingDay: 1,
    autoBooking: true,
    savingsMode: "fixed",
    savingsAmount: 10_000,
    savingsDay: 5,
    savingsGrowth: 0,
    savingsGrowthMonth: 1,
    targetKind: "default",
    targetAmount: null,
    targetDate: null,
    targetPriceBasis: null,
    accrualStart: "2026-10-12",
    ...overrides,
  }) as NonNullable<InvestmentView["terms"]>;

describe("usedReturn", () => {
  it("prefers the expected return and falls back to the historical one", () => {
    expect(usedReturn(view({ terms: terms() }))).toEqual({ rate: 6_000_000, source: "expected" });
    expect(usedReturn(view({ terms: terms({ expectedReturn: null }) }))).toEqual({
      rate: 4_000_000,
      source: "historical",
    });
    expect(usedReturn(view({ historicalReturn: null }))).toBeNull();
    expect(projectionInput(view({ historicalReturn: null }))).toBeNull();
  });
});

describe("usedVolatility", () => {
  it("prefers the expected volatility; 0 switches the range off", () => {
    const history = { historicalVolatility: 12_000_000 };
    expect(usedVolatility(view(history))).toEqual({ rate: 12_000_000, source: "historical" });
    expect(
      usedVolatility(view({ ...history, terms: terms({ expectedVolatility: 15_000_000 }) })),
    ).toEqual({ rate: 15_000_000, source: "expected" });
    expect(
      usedVolatility(view({ ...history, terms: terms({ expectedVolatility: 0 }) })),
    ).toBeNull();
    expect(usedVolatility(view())).toBeNull();
  });
});

describe("monthlySavings", () => {
  const schedules = {
    monthly: [{ id: "a", amount: 25_000, nextDate: "2026-10-20" }],
    total: 25_000,
    day: 20,
    otherCount: 0,
  };
  it("adds the yearly increase in both modes", () => {
    const grown = { savingsGrowth: 3_000_000, savingsGrowthMonth: 4 };
    const growth = { rate: 3_000_000, month: 4 };
    expect(monthlySavings(view({ terms: terms(grown) }))).toEqual({
      amount: 10_000,
      day: 5,
      growth,
    });
    expect(
      monthlySavings(
        view({
          terms: terms({ ...grown, savingsMode: "schedules", savingsAmount: null }),
          schedules,
        }),
      ),
    ).toEqual({ amount: 25_000, day: 20, growth });
  });

  it("uses the fixed amount, the schedules or nothing", () => {
    expect(monthlySavings(view({ terms: terms() }))).toEqual({ amount: 10_000, day: 5 });
    expect(monthlySavings(view({ schedules }))).toEqual({ amount: 25_000, day: 20 });
    expect(
      monthlySavings(
        view({ terms: terms({ savingsMode: "schedules", savingsAmount: null }), schedules }),
      ),
    ).toEqual({ amount: 25_000, day: 20 });
    expect(monthlySavings(view())).toEqual({ amount: 0, day: 1 });
    expect(monthlySavings(view({ schedules: { ...schedules, otherCount: 1 } }))).toEqual({
      amount: 0,
      day: 1,
    });
  });
});

describe("planTarget and nextSavingsDate", () => {
  it("reads the plan target", () => {
    expect(planTarget(null)).toEqual({ kind: "default" });
    expect(planTarget(terms({ targetKind: "amount", targetAmount: 5_000_000 }))).toEqual({
      kind: "amount",
      amount: 5_000_000,
    });
    expect(planTarget(terms({ targetKind: "date", targetDate: "2030-01-01" }))).toEqual({
      kind: "date",
      date: "2030-01-01",
    });
  });
  it("finds the next savings date", () => {
    expect(nextSavingsDate("2026-10-12", 20)).toBe("2026-10-20");
    expect(nextSavingsDate("2026-10-12", 1)).toBe("2026-11-01");
    expect(nextSavingsDate("2026-12-12", 1)).toBe("2027-01-01");
  });
});

describe("chartPoints", () => {
  const v = view({ terms: terms() });
  const input = projectionInput(v);
  if (!input) throw new Error("no input");
  const plan = projectInvestment(input);

  it("shows the history up to today and the projection after it", () => {
    const rows = aggregateInvestment(plan.steps, "month", v);
    const points = chartPoints({
      months: v.months,
      today: v.today,
      resolution: "month",
      plan: rows,
    });
    expect(points.slice(0, 3).map((p) => [p.key, p.contributed, p.gain])).toEqual([
      ["2026-08", 1_000_000, 50_000],
      ["2026-09", 1_000_000, 80_000],
      ["2026-10", 1_000_000, 100_000],
    ]);
    expect(points[2]?.projContributed).toBeUndefined();
    expect(points[3]).toMatchObject({ key: "2026-11" });
    expect(points[3]?.contributed).toBeUndefined();
    expect(points[3]?.projContributed).toBe(1_010_000);
  });

  it("uses the year end for the history in the yearly view", () => {
    const rows = aggregateInvestment(plan.steps, "year", v);
    const points = chartPoints({
      months: v.months,
      today: v.today,
      resolution: "year",
      plan: rows,
    });
    expect(points[0]).toMatchObject({ key: "2026", contributed: 1_000_000, gain: 100_000 });
    expect(points[1]?.key).toBe("2027");
  });

  it("starts the scenario at today's value", () => {
    const rows = aggregateInvestment(plan.steps, "month", v);
    const points = chartPoints({
      months: v.months,
      today: v.today,
      resolution: "month",
      plan: rows,
      scenario: rows,
    });
    expect(points[2]?.scenarioValue).toBe(1_100_000);
    expect(points[3]?.scenarioValue).toBe(rows[0]?.value);
  });
});

describe("realHistory", () => {
  const inflation = {
    region: "DEU",
    status: "ok" as const,
    latestMonth: "2026-09",
    index: [
      { month: "2026-09", value: 100 },
      { month: "2026-10", value: 100 },
    ],
    dataStart: "2026-09",
    olderThanData: true,
  };

  it("converts from the start of the index on", () => {
    expect(realHistory(view({ inflation, expectedInflation: 0 }))).toEqual([
      { month: "2026-09", contributed: 1_000_000, balance: 1_080_000 },
      { month: "2026-10", contributed: 1_000_000, balance: 1_100_000 },
    ]);
  });

  it("is left out without a current index", () => {
    expect(realHistory(view())).toBeNull();
    expect(realHistory(view({ inflation: { ...inflation, status: "outdated" } }))).toBeNull();
  });
});

describe("withdrawalStart", () => {
  it("starts from the balance right away", () => {
    expect(withdrawalStart(view(), "2026-10-13")).toEqual({
      value: 1_100_000,
      basis: 1_000_000,
    });
  });

  it("saves on until the withdrawals begin", () => {
    const saving = view({ terms: terms({ savingsMode: "fixed", savingsAmount: 10_000 }) });
    const later = withdrawalStart(saving, "2027-10-12");
    expect(later.basis).toBe(1_000_000 + 12 * 10_000);
    expect(later.value).toBeGreaterThan(1_100_000 + 12 * 10_000);
  });
});
