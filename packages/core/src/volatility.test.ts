import { describe, expect, it } from "vitest";
import { type InvestmentProjectionInput, projectInvestment } from "./investment.ts";
import {
  type AccountDay,
  historicalVolatility,
  investmentRange,
  rangeOn,
  seededRandom,
} from "./volatility.ts";

const monthDate = (i: number) =>
  `${2024 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}-01`;

/** 100.000 at first, then a value update a month with the given returns. */
function history(returns: number[]): AccountDay[] {
  let value = 10_000_000;
  return [
    { date: monthDate(0), total: value, contributed: value, valuation: false },
    ...returns.map((r, i) => {
      const gain = Math.round(value * r);
      value += gain;
      return { date: monthDate(i + 1), total: gain, contributed: 0, valuation: true };
    }),
  ];
}

describe("historicalVolatility", () => {
  it("annualises the spread of the returns", () => {
    const swinging = Array.from({ length: 24 }, (_, i) => (i % 2 ? -0.03 : 0.03));
    // About 3 % a month, so about 3 % × √12 a year.
    const volatility = historicalVolatility(history(swinging)) ?? 0;
    expect(volatility / 1_000_000).toBeGreaterThan(10);
    expect(volatility / 1_000_000).toBeLessThan(11);
    expect(historicalVolatility(history(Array(24).fill(0.01)))).toBeLessThan(200_000);
  });

  it("needs twelve returns over a year", () => {
    expect(historicalVolatility(history(Array(11).fill(0.01)))).toBeNull();
    expect(historicalVolatility(history(Array(12).fill(0.01)))).not.toBeNull();
    expect(historicalVolatility([])).toBeNull();
    // Exactly one year of monthly values is enough.
    const year = history(Array(12).fill(0.01)).map((day, i) => ({
      ...day,
      date: i === 12 ? "2025-01-01" : monthDate(i),
    }));
    expect(historicalVolatility(year)).not.toBeNull();
  });

  it("does not take payments for returns, nor days without a new value", () => {
    const days = history(Array(13).fill(0));
    const paid = days.flatMap((day, i) =>
      i === 0
        ? [day]
        : [
            {
              date: day.date.replace(/-01$/, "-10"),
              total: 50_000,
              contributed: 50_000,
              valuation: false,
            },
            day,
          ],
    );
    paid.sort((a, b) => a.date.localeCompare(b.date));
    expect(historicalVolatility(paid)).toBe(0);
  });
});

const input: InvestmentProjectionInput = {
  today: "2026-10-12",
  balance: 1_000_000,
  contributed: 1_000_000,
  rate: 5_000_000,
  booking: { frequency: "monthly", day: 1 },
  accruedFrom: "2026-10-01",
  savings: { amount: 20_000, day: 1 },
  target: { kind: "default" },
};

describe("investmentRange", () => {
  it("is the same every time and spreads around the expected path", () => {
    const range = investmentRange(input, 15_000_000, { paths: 500 });
    expect(investmentRange(input, 15_000_000, { paths: 500 })).toEqual(range);
    const plan = projectInvestment(input);
    const end = rangeOn(range, plan.endDate);
    expect(end?.low).toBeLessThan(end?.median ?? 0);
    expect(end?.median).toBeLessThan(end?.high ?? 0);
    expect(Math.abs((end?.median ?? 0) / plan.endValue - 1)).toBeLessThan(0.05);
    expect(range.reached).toBeNull();
  });

  it("collapses to the expected path without volatility", () => {
    const range = investmentRange(input, 0, { paths: 3, random: seededRandom(7) });
    const end = rangeOn(range, projectInvestment(input).endDate);
    expect(end?.low).toBe(end?.high);
    expect(Math.abs((end?.median ?? 0) - projectInvestment(input).endValue)).toBeLessThan(10_000);
  });

  it("gives a span of dates for an amount", () => {
    const { reached } = investmentRange(
      { ...input, target: { kind: "amount", amount: 3_000_000 } },
      15_000_000,
      { paths: 500 },
    );
    expect(reached?.early && reached.median && reached.late).toBeTruthy();
    expect((reached?.early ?? "") < (reached?.median ?? "")).toBe(true);
    expect((reached?.median ?? "") < (reached?.late ?? "")).toBe(true);
  });

  it("leaves a date open that too few paths reach", () => {
    const { reached } = investmentRange(
      {
        ...input,
        rate: 0,
        savings: { amount: 0, day: 1 },
        target: { kind: "amount", amount: 900_000_000 },
      },
      10_000_000,
      { paths: 100 },
    );
    expect(reached).toEqual({ early: null, median: null, late: null });
  });
});
