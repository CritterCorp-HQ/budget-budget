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
  runwayDays,
  runwayReport,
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

describe("runwayDays", () => {
  it("divides the available money by the daily spending at 30.44 days a month", () => {
    // 3 000 available, 1 000 a month: 3 months = 91.32 days
    expect(runwayDays(300000, 100000, 1)).toBe(91);
    // the same spending as the sum of three months of 333.33...
    expect(runwayDays(300000, 300000, 3)).toBe(91);
    expect(runwayDays(100000, 100000, 1)).toBe(30);
    expect(runwayDays(150000, 100000, 1)).toBe(46); // 45.66
  });

  it("is 0 days without money and no value without spending", () => {
    expect(runwayDays(0, 100000, 1)).toBe(0);
    expect(runwayDays(-5000, 100000, 1)).toBe(0);
    expect(runwayDays(300000, 0, 3)).toBeNull();
    expect(runwayDays(300000, -2000, 3)).toBeNull(); // refunds exceeding spending
    expect(runwayDays(-5000, 0, 3)).toBeNull();
    expect(runwayDays(300000, 100000, 0)).toBeNull();
  });
});

describe("runwayReport", () => {
  const spendPerMonth = (from: string, to: string, amount: number) =>
    monthRange(m(from), m(to)).map((month) => ({ month, amount: -amount }));

  it("computes one value per month end from the previous 12 full months", () => {
    const r = runwayReport({
      months: [m("2026-03"), m("2026-04")],
      balances: [
        { month: m("2025-01"), amount: 500000 }, // opening balance
        { month: m("2026-03"), amount: -100000 },
        { month: m("2026-04"), amount: 40000 },
      ],
      availableToday: 0,
      spending: [
        ...spendPerMonth("2025-01", "2026-02", 100000),
        { month: m("2026-03"), amount: -200000 },
        { month: m("2026-04"), amount: -50000 },
      ],
      currentMonth: m("2026-12"),
      startMonth: m("2025-01"),
    });
    // 2026-03: window 2025-04..2026-03 = 11 * 100000 + 200000 over 12 months
    expect(r.points[0]).toEqual({
      month: "2026-03",
      available: 400000,
      averageSpending: roundDiv(1300000, 12),
      days: roundDiv(400000 * 3044 * 12, 1300000 * 100),
    });
    // 2026-04: window 2025-05..2026-04 = 10 * 100000 + 200000 + 50000
    expect(r.points[1]).toMatchObject({
      month: "2026-04",
      available: 440000,
      averageSpending: roundDiv(1250000, 12),
    });
  });

  it("averages only the months since the budget started", () => {
    const r = runwayReport({
      months: [m("2026-04")],
      balances: [{ month: m("2026-02"), amount: 90000 }],
      availableToday: 0,
      spending: [
        { month: m("2026-02"), amount: -30000 },
        { month: m("2026-03"), amount: -60000 },
        { month: m("2026-04"), amount: -30000 },
        { month: m("2025-12"), amount: -999999 }, // before the start: ignored
      ],
      currentMonth: m("2026-12"),
      startMonth: m("2026-02"),
    });
    // three months of 40000 on average, 90000 available: 2.25 months = 68.49 days
    expect(r.points[0]).toEqual({
      month: "2026-04",
      available: 90000,
      averageSpending: 40000,
      days: 68,
    });
  });

  it("is 0 days with negative available money and null without spending", () => {
    const r = runwayReport({
      months: [m("2026-01"), m("2026-02"), m("2026-03")],
      balances: [
        { month: m("2026-01"), amount: 10000 },
        { month: m("2026-02"), amount: -30000 },
      ],
      availableToday: 0,
      spending: [{ month: m("2026-02"), amount: -30000 }],
      currentMonth: m("2026-12"),
      startMonth: m("2026-01"),
    });
    expect(r.points.map((p) => [p.available, p.days])).toEqual([
      [10000, null], // January: nothing spent yet
      [-20000, 0],
      [-20000, 0],
    ]);
    expect(r.points[0]?.averageSpending).toBe(0);
  });

  it("has no value before the budget started or without any transaction", () => {
    const empty = runwayReport({
      months: [m("2026-05")],
      balances: [],
      availableToday: 0,
      spending: [],
      currentMonth: m("2026-05"),
      startMonth: null,
    });
    expect(empty.points).toEqual([
      { month: "2026-05", available: 0, averageSpending: 0, days: null },
    ]);
    expect(empty.current.days).toBeNull();
  });

  it("never counts the incomplete current month; its point equals today's value", () => {
    const r = runwayReport({
      months: [m("2026-10"), m("2026-11"), m("2026-12")],
      balances: [
        { month: m("2026-09"), amount: 300000 },
        { month: m("2026-12"), amount: 50000 }, // includes a future-dated booking
      ],
      availableToday: 280000,
      spending: [
        { month: m("2026-09"), amount: -100000 },
        { month: m("2026-10"), amount: -100000 },
        { month: m("2026-11"), amount: -100000 },
        { month: m("2026-12"), amount: -20000 }, // current month so far
      ],
      currentMonth: m("2026-12"),
      startMonth: m("2026-09"),
    });
    const december = r.points[2];
    expect(december).toEqual({ month: "2026-12", ...r.current });
    expect(r.current).toEqual({
      available: 280000,
      averageSpending: 100000,
      days: runwayDays(280000, 400000, 4),
    });
    // a later month uses the same window as the current one but its own month-end balance
    const later = runwayReport({
      months: [m("2027-01")],
      balances: [{ month: m("2026-12"), amount: 350000 }],
      availableToday: 280000,
      spending: [{ month: m("2026-11"), amount: -100000 }],
      currentMonth: m("2026-12"),
      startMonth: m("2026-11"),
    });
    expect(later.points[0]).toMatchObject({ available: 350000, averageSpending: 100000 });
  });
});
