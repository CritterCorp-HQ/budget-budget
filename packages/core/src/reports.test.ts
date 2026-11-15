import { describe, expect, it } from "vitest";
import type { MonthKey } from "./month.ts";
import {
  averagePerMonth,
  fillMonths,
  incomeExpenseReport,
  monthCount,
  monthRange,
  netWorthSeries,
  roundDiv,
  shareBasisPoints,
  spendingReport,
} from "./reports.ts";

const m = (s: string) => s as MonthKey;

describe("monthRange", () => {
  it("lists months inclusive, across a year boundary", () => {
    expect(monthRange(m("2026-11"), m("2027-02"))).toEqual([
      "2026-11",
      "2026-12",
      "2027-01",
      "2027-02",
    ]);
    expect(monthRange(m("2026-03"), m("2026-03"))).toEqual(["2026-03"]);
    expect(monthRange(m("2026-04"), m("2026-03"))).toEqual([]);
    expect(monthCount(m("2026-11"), m("2027-02"))).toBe(4);
    expect(monthCount(m("2026-04"), m("2026-03"))).toBe(0);
  });
});

describe("rounding", () => {
  it("rounds half away from zero", () => {
    expect(roundDiv(5, 2)).toBe(3);
    expect(roundDiv(-5, 2)).toBe(-3);
    expect(roundDiv(4, 3)).toBe(1);
    expect(roundDiv(1, 0)).toBe(0);
    expect(averagePerMonth(1000, 3)).toBe(333);
    expect(averagePerMonth(2000, 3)).toBe(667);
  });
  it("computes shares in basis points, never negative", () => {
    expect(shareBasisPoints(1, 3)).toBe(3333);
    expect(shareBasisPoints(2, 3)).toBe(6667);
    expect(shareBasisPoints(-5, 10)).toBe(0);
    expect(shareBasisPoints(5, 0)).toBe(0);
    expect(shareBasisPoints(5, -5)).toBe(0);
  });
});

describe("fillMonths", () => {
  it("fills gaps with 0 and adds duplicates", () => {
    const months = [m("2026-01"), m("2026-02"), m("2026-03")];
    expect(
      fillMonths(months, [
        { month: m("2026-02"), amount: 5 },
        { month: m("2026-02"), amount: 7 },
        { month: m("2025-12"), amount: 99 },
      ]),
    ).toEqual([0, 12, 0]);
  });
});

describe("spendingReport", () => {
  const months = [m("2026-01"), m("2026-02")];
  it("flips signs, nets refunds, sorts and computes shares", () => {
    const r = spendingReport(months, [
      { categoryId: "a", month: m("2026-01"), amount: -7000 },
      { categoryId: "a", month: m("2026-02"), amount: 1000 },
      { categoryId: "b", month: m("2026-02"), amount: -4000 },
      { categoryId: null, month: m("2026-01"), amount: -1000 },
      { categoryId: "z", month: m("2026-01"), amount: 0 },
    ]);
    expect(r.total).toEqual({ perMonth: [8000, 3000], total: 11000, average: 5500 });
    expect(r.categories.map((c) => c.categoryId)).toEqual(["a", "b", null]);
    expect(r.categories[0]).toMatchObject({
      perMonth: [7000, -1000],
      total: 6000,
      average: 3000,
      shareBp: 5455,
    });
    expect(r.categories[2]?.shareBp).toBe(909);
  });
  it("is empty without rows", () => {
    expect(spendingReport(months, []).total.total).toBe(0);
  });
});

describe("incomeExpenseReport", () => {
  it("computes the net per month", () => {
    const r = incomeExpenseReport(
      [m("2026-01"), m("2026-02")],
      [{ month: m("2026-01"), amount: 3000 }],
      [
        { month: m("2026-01"), amount: -1000 },
        { month: m("2026-02"), amount: -500 },
      ],
    );
    expect(r.net.perMonth).toEqual([2000, -500]);
    expect(r.net.total).toBe(1500);
    expect(r.expense.perMonth).toEqual([1000, 500]);
  });
});

describe("netWorthSeries", () => {
  it("runs balances per account from the opening and splits by sign", () => {
    const months = [m("2026-02"), m("2026-03"), m("2026-04")];
    const series = netWorthSeries(months, [
      { accountId: "giro", month: m("2025-12"), amount: 10000 },
      { accountId: "giro", month: m("2026-02"), amount: -2000 },
      { accountId: "card", month: m("2026-03"), amount: -3000 },
      { accountId: "giro", month: m("2026-04"), amount: -9000 },
    ]);
    expect(series).toEqual([
      { month: "2026-02", assets: 8000, debts: 0, net: 8000 },
      { month: "2026-03", assets: 8000, debts: -3000, net: 5000 },
      { month: "2026-04", assets: 0, debts: -4000, net: -4000 },
    ]);
  });
});
