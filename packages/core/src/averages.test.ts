import { describe, expect, it } from "vitest";
import { averageUp, historyAverages, monthsBetween } from "./averages.ts";
import type { CategoryAmount } from "./budget.ts";
import type { MonthKey } from "./month.ts";

const m = (key: string) => key as MonthKey;
const row = (categoryId: string, month: string, amount: number): CategoryAmount => ({
  categoryId,
  month: m(month),
  amount,
});

describe("monthsBetween", () => {
  it("counts the months from the first up to, not including, the second", () => {
    expect(monthsBetween(m("2026-08"), m("2026-11"))).toBe(3);
    expect(monthsBetween(m("2025-11"), m("2026-11"))).toBe(12);
    expect(monthsBetween(m("2026-11"), m("2026-11"))).toBe(0);
    expect(monthsBetween(m("2027-01"), m("2026-11"))).toBe(0);
  });
});

describe("averageUp", () => {
  it("rounds up to the minor unit", () => {
    expect(averageUp(10, 3)).toBe(4);
    expect(averageUp(9, 3)).toBe(3);
    expect(averageUp(1, 3)).toBe(1);
  });
  it("is 0 for nothing, negative sums and no months", () => {
    expect(averageUp(0, 3)).toBe(0);
    expect(averageUp(-500, 3)).toBe(0);
    expect(averageUp(500, 0)).toBe(0);
  });
});

describe("historyAverages", () => {
  const data = {
    assigned: [
      row("a", "2026-06", 30000),
      row("a", "2026-08", 10000),
      row("a", "2026-09", 20000),
      row("a", "2026-10", 20000),
      row("a", "2026-11", 99999), // the month itself and later months never count
      row("a", "2027-01", 99999),
    ],
    activity: [
      row("a", "2026-06", -9000),
      row("a", "2026-09", -5000),
      row("a", "2026-10", -4000),
      row("b", "2026-10", 700), // net refund
    ],
    firstMonth: m("2026-06"),
  };

  it("averages the 3 months before and all months since the first one", () => {
    const result = historyAverages(data, m("2026-11"), ["a", "b", "c"]);
    expect(result.months).toEqual({ last3: 3, all: 5 });
    expect(result.categories.a).toEqual({
      last3: { assigned: 16667, spent: 3000 }, // 50000 ÷ 3 rounded up; 9000 ÷ 3
      all: { assigned: 16000, spent: 3600 }, // 80000 ÷ 5; 18000 ÷ 5
    });
  });

  it("never assigns negative amounts: a net refund counts as 0 spent", () => {
    const result = historyAverages(data, m("2026-11"), ["b"]);
    expect(result.categories.b).toEqual({
      last3: { assigned: 0, spent: 0 },
      all: { assigned: 0, spent: 0 },
    });
  });

  it("gives categories without data zeros", () => {
    expect(historyAverages(data, m("2026-11"), ["c"]).categories.c?.all).toEqual({
      assigned: 0,
      spent: 0,
    });
  });

  it("averages over the months that exist when there are fewer than 3", () => {
    const result = historyAverages({ ...data, firstMonth: m("2026-10") }, m("2026-11"), ["a"]);
    expect(result.months).toEqual({ last3: 1, all: 1 });
    expect(result.categories.a).toEqual({
      last3: { assigned: 20000, spent: 4000 },
      all: { assigned: 20000, spent: 4000 },
    });
  });

  it("ignores data before the first month and has no history at or after it", () => {
    const early = historyAverages({ ...data, firstMonth: m("2026-09") }, m("2026-11"), ["a"]);
    expect(early.months).toEqual({ last3: 2, all: 2 });
    expect(early.categories.a?.all).toEqual({ assigned: 20000, spent: 4500 });
    for (const firstMonth of [m("2026-11"), m("2027-03"), null]) {
      const none = historyAverages({ ...data, firstMonth }, m("2026-11"), ["a"]);
      expect(none.months).toEqual({ last3: 0, all: 0 });
      expect(none.categories.a?.all).toEqual({ assigned: 0, spent: 0 });
    }
  });

  it("counts months without data inside the span as zero", () => {
    const result = historyAverages(
      { assigned: [row("a", "2026-01", 1200)], activity: [], firstMonth: m("2026-01") },
      m("2026-11"),
      ["a"],
    );
    expect(result.categories.a?.all.assigned).toBe(120); // 1200 ÷ 10 months
    expect(result.categories.a?.last3.assigned).toBe(0);
  });
});
