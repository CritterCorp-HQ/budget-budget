import { describe, expect, it } from "vitest";
import type { MonthKey } from "./month.ts";
import {
  assignedWindowStart,
  distributeNeeded,
  type TargetDefinition,
  type TargetInputs,
  targetNeeded,
  targetProgress,
  targetStatus,
} from "./targets.ts";

const m = (key: string) => key as MonthKey;
const inputs = (partial: Partial<TargetInputs> = {}): TargetInputs => ({
  available: 0,
  start: 0,
  assigned: 0,
  activity: 0,
  assignedSincePeriodStart: 0,
  ...partial,
});
const needed = (t: TargetDefinition, month: string, i: Partial<TargetInputs> = {}) =>
  targetNeeded(t, inputs(i), m(month));

describe("balance", () => {
  const t: TargetDefinition = { type: "balance", amount: 10000 };
  it("never needs anything per month", () => {
    expect(needed(t, "2026-11", { start: -500 })).toBe(0);
  });
  it("measures the available balance", () => {
    expect(targetProgress(t, inputs({ available: 2500 }), m("2026-11"))).toBe(0.25);
    expect(targetProgress(t, inputs({ available: 25000 }), m("2026-11"))).toBe(1);
    expect(targetProgress(t, inputs({ available: -300 }), m("2026-11"))).toBe(0);
  });
  it("is funded once the balance is reached", () => {
    expect(targetStatus(t, inputs({ available: 9999 }), m("2026-11")).funded).toBe(false);
    expect(targetStatus(t, inputs({ available: 10000 }), m("2026-11")).funded).toBe(true);
  });
});

describe("balance by date", () => {
  const t: TargetDefinition = { type: "balance_by_date", amount: 120000, month: m("2027-02") };
  it("spreads the missing amount over the months left, including this one", () => {
    expect(needed(t, "2026-11")).toBe(30000); // Nov, Dec, Jan, Feb
    expect(needed(t, "2026-12")).toBe(40000);
    expect(needed(t, "2027-02")).toBe(120000);
  });
  it("starts from what the category already holds", () => {
    expect(needed(t, "2026-11", { start: 20000 })).toBe(25000);
    expect(needed(t, "2026-11", { start: 120000 })).toBe(0);
    expect(needed(t, "2026-11", { start: 200000 })).toBe(0);
  });
  it("subtracts what is already assigned this month and never goes negative", () => {
    expect(needed(t, "2026-11", { assigned: 10000 })).toBe(20000);
    expect(needed(t, "2026-11", { assigned: 30000 })).toBe(0);
    expect(needed(t, "2026-11", { assigned: 99999 })).toBe(0);
  });
  it("needs everything at once in the target month and after it", () => {
    expect(needed(t, "2027-02", { start: 100000 })).toBe(20000);
    expect(needed(t, "2027-03", { start: 100000 })).toBe(20000);
    expect(needed(t, "2030-01", { start: 100000 })).toBe(20000);
  });
  it("rounds up to the minor unit", () => {
    const small: TargetDefinition = { type: "balance_by_date", amount: 1000, month: m("2027-01") };
    expect(needed(small, "2026-11")).toBe(334);
    expect(needed(small, "2026-12")).toBe(500);
  });
  it("catches up an overspent start", () => {
    expect(needed(t, "2026-11", { start: -5000 })).toBe(31250);
    expect(needed(t, "2027-02", { start: -5000 })).toBe(125000);
  });
  it("shows progress against the balance", () => {
    expect(targetProgress(t, inputs({ available: 60000 }), m("2026-11"))).toBe(0.5);
  });
  it("handles year boundaries", () => {
    const next: TargetDefinition = { type: "balance_by_date", amount: 5000, month: m("2027-01") };
    expect(needed(next, "2026-12")).toBe(2500);
  });
});

describe("set aside, weekly", () => {
  // 2026-11-06 is a Friday: 4 in Nov and Dec 2026, 5 in Jan 2027.
  const t: TargetDefinition = {
    type: "set_aside",
    amount: 1000,
    unit: "weeks",
    count: 1,
    due: "2026-11-06",
  };
  it("counts the due weekdays in the month", () => {
    expect(needed(t, "2026-11")).toBe(4000);
    expect(needed(t, "2026-12")).toBe(4000);
    expect(needed(t, "2027-01")).toBe(5000);
  });
  it("counts backwards before the first due date too", () => {
    expect(needed(t, "2026-10")).toBe(5000); // 2, 9, 16, 23, 30
  });
  it("supports every second week", () => {
    const biweekly: TargetDefinition = { ...t, count: 2 };
    expect(needed(biweekly, "2026-11")).toBe(2000); // 6, 20
    expect(needed(biweekly, "2026-12")).toBe(2000); // 4, 18
    expect(needed(biweekly, "2027-01")).toBe(3000); // 1, 15, 29
  });
  it("counts a due date on the first and on the last day of a month", () => {
    const first: TargetDefinition = { ...t, due: "2027-01-01" };
    expect(needed(first, "2027-01")).toBe(5000);
    expect(needed(first, "2026-12")).toBe(4000); // 4, 11, 18, 25
    const last: TargetDefinition = { ...t, due: "2026-11-30" }; // Monday
    expect(needed(last, "2026-11")).toBe(5000); // 2, 9, 16, 23, 30
    expect(needed(last, "2026-12")).toBe(4000); // 7, 14, 21, 28
  });
  it("subtracts what is assigned in the month", () => {
    expect(needed(t, "2027-01", { assigned: 3000 })).toBe(2000);
    expect(needed(t, "2027-01", { assigned: 9000 })).toBe(0);
  });
  it("ignores the start balance", () => {
    expect(needed(t, "2026-11", { start: -100000 })).toBe(4000);
    expect(needed(t, "2026-11", { start: 100000 })).toBe(4000);
  });
  it("measures progress against the month's due dates", () => {
    expect(targetProgress(t, inputs({ assigned: 2000 }), m("2026-11"))).toBe(0.5);
    expect(targetProgress(t, inputs({ assigned: 9000 }), m("2026-11"))).toBe(1);
  });
  it("has no window", () => {
    expect(assignedWindowStart(t, m("2026-11"))).toBeNull();
  });
  it("has no progress in a month without a due date", () => {
    const every5: TargetDefinition = { ...t, count: 5 }; // every 35 days: 6 Nov, 11 Dec, 15 Jan
    expect(targetProgress(every5, inputs(), m("2026-11"))).toBe(0);
    const sparse: TargetDefinition = { ...t, count: 9 }; // every 63 days: 6 Nov, 8 Jan, 12 Mar
    expect(needed(sparse, "2026-12")).toBe(0);
    expect(targetProgress(sparse, inputs(), m("2026-12"))).toBeNull();
    expect(targetStatus(sparse, inputs(), m("2026-12")).funded).toBe(true);
  });
});

describe("set aside, monthly", () => {
  const t: TargetDefinition = {
    type: "set_aside",
    amount: 4500,
    unit: "months",
    count: 1,
    due: "2026-11-15",
  };
  it("needs the amount every month", () => {
    expect(needed(t, "2026-11")).toBe(4500);
    expect(needed(t, "2027-06")).toBe(4500);
    expect(needed(t, "2026-01")).toBe(4500);
  });
  it("is reduced by the assigned amount", () => {
    expect(needed(t, "2026-11", { assigned: 1500 })).toBe(3000);
    expect(needed(t, "2026-11", { assigned: 4500 })).toBe(0);
    expect(targetProgress(t, inputs({ assigned: 1500 }), m("2026-11"))).toBeCloseTo(1 / 3);
  });
  it("isn't affected by spending: only assignments count", () => {
    expect(needed(t, "2026-11", { available: -9000, start: -9000 })).toBe(4500);
  });
});

describe("set aside, longer periods", () => {
  const quarterly: TargetDefinition = {
    type: "set_aside",
    amount: 30000,
    unit: "months",
    count: 3,
    due: "2026-12-15",
  };
  it("spreads the rest over the months up to the due date", () => {
    expect(needed(quarterly, "2026-11")).toBe(15000); // Nov, Dec
    expect(needed(quarterly, "2026-11", { assignedSincePeriodStart: 10000 })).toBe(10000);
    expect(needed(quarterly, "2026-12", { assignedSincePeriodStart: 20000 })).toBe(10000);
  });
  it("starts the next period after the due month", () => {
    expect(needed(quarterly, "2027-01")).toBe(10000); // Jan, Feb, Mar
    expect(needed(quarterly, "2027-03")).toBe(30000);
    expect(needed(quarterly, "2027-04")).toBe(10000); // next due 2027-06: Apr, May, Jun
    expect(needed(quarterly, "2027-04", { assignedSincePeriodStart: 10000 })).toBe(6667);
  });
  it("rounds up", () => {
    expect(needed(quarterly, "2027-01", { assignedSincePeriodStart: 1 })).toBe(10000); // ceil(29999/3)
    expect(needed(quarterly, "2027-01", { assignedSincePeriodStart: 3 })).toBe(9999);
  });
  it("needs nothing once the period is covered", () => {
    expect(needed(quarterly, "2026-11", { assignedSincePeriodStart: 30000 })).toBe(0);
    expect(needed(quarterly, "2026-11", { assignedSincePeriodStart: 45000 })).toBe(0);
  });
  it("subtracts this month's assignment", () => {
    expect(needed(quarterly, "2026-11", { assigned: 4000 })).toBe(11000);
    expect(needed(quarterly, "2026-11", { assigned: 20000 })).toBe(0);
  });
  it("counts the assignments of the period so far as progress", () => {
    const i = inputs({ assignedSincePeriodStart: 10000, assigned: 5000 });
    expect(targetProgress(quarterly, i, m("2026-11"))).toBe(0.5);
  });
  it("has the previous due month as window start", () => {
    expect(assignedWindowStart(quarterly, m("2026-11"))).toBe("2026-09");
    expect(assignedWindowStart(quarterly, m("2026-12"))).toBe("2026-09");
    expect(assignedWindowStart(quarterly, m("2027-01"))).toBe("2026-12");
    expect(assignedWindowStart(quarterly, m("2027-04"))).toBe("2027-03");
  });

  const yearly: TargetDefinition = {
    type: "set_aside",
    amount: 120000,
    unit: "years",
    count: 1,
    due: "2027-03-10",
  };
  it("works yearly", () => {
    expect(needed(yearly, "2026-11")).toBe(24000); // Nov..Mar = 5 months
    expect(needed(yearly, "2027-03")).toBe(120000);
    expect(needed(yearly, "2027-04")).toBe(10000); // Apr 2027..Mar 2028 = 12
  });
  it("rolls a due date in the past forward by whole periods", () => {
    const past: TargetDefinition = { ...yearly, due: "2026-03-10" };
    expect(needed(past, "2026-11")).toBe(24000);
    expect(needed(past, "2026-03")).toBe(120000);
    expect(needed(past, "2026-04")).toBe(10000);
    expect(assignedWindowStart(past, m("2026-11"))).toBe("2026-03");
    expect(assignedWindowStart(past, m("2026-03"))).toBe("2025-03");
    expect(assignedWindowStart(past, m("2026-04"))).toBe("2026-03");
    expect(needed(past, "2031-03")).toBe(120000);
    expect(assignedWindowStart(past, m("2031-04"))).toBe("2031-03");
  });
  it("every two years", () => {
    const biennial: TargetDefinition = { ...yearly, count: 2, due: "2024-06-30" };
    expect(needed(biennial, "2026-06")).toBe(120000); // due 2026-06-30
    expect(needed(biennial, "2026-07")).toBe(5000); // next due 2028-06: 24 months
  });
  it("clamps the day of month without drifting", () => {
    const leap: TargetDefinition = { ...yearly, due: "2024-02-29" };
    expect(needed(leap, "2025-02")).toBe(120000);
    expect(needed(leap, "2028-02")).toBe(120000);
    expect(assignedWindowStart(leap, m("2028-03"))).toBe("2028-02");
  });
  it("counts a month before the first due date to the first period", () => {
    expect(needed(yearly, "2025-03")).toBe(4800); // 25 months
    expect(assignedWindowStart(yearly, m("2026-11"))).toBe("2026-03");
  });
});

describe("refill", () => {
  const monthly: TargetDefinition = {
    type: "refill",
    amount: 50000,
    unit: "months",
    count: 1,
    due: "2026-11-01",
  };
  it("tops up to the amount", () => {
    expect(needed(monthly, "2026-11", { start: 20000 })).toBe(30000);
    expect(needed(monthly, "2026-11", { start: 50000 })).toBe(0);
    expect(needed(monthly, "2026-11", { start: 70000 })).toBe(0);
  });
  it("catches up an overspent start", () => {
    expect(needed(monthly, "2026-11", { start: -5000 })).toBe(55000);
  });
  it("subtracts this month's assignment", () => {
    expect(needed(monthly, "2026-11", { start: 20000, assigned: 10000 })).toBe(20000);
    expect(needed(monthly, "2026-11", { start: 20000, assigned: 40000 })).toBe(0);
  });
  describe("spread over a longer period", () => {
    // Due in November, every 3 months: windows 09–11, 12–02, 03–05, ...
    const quarterly: TargetDefinition = {
      type: "refill",
      amount: 40000,
      unit: "months",
      count: 3,
      due: "2026-11-01",
    };
    it("spreads the amount over the months ending with the due month, extra cent first", () => {
      expect(needed(quarterly, "2026-09")).toBe(13334);
      // Assigned 133.34 in September, so 266.66 is left for two months.
      expect(needed(quarterly, "2026-10", { start: 13334 })).toBe(13333);
      expect(needed(quarterly, "2026-11", { start: 26667 })).toBe(13333);
    });
    it("includes the due month and starts the next window right after it", () => {
      expect(needed(quarterly, "2026-11", { start: 0 })).toBe(40000); // last month: all that is left
      expect(needed(quarterly, "2026-12", { start: 40000 })).toBe(0);
      expect(needed(quarterly, "2026-12", { start: 0 })).toBe(13334);
      expect(needed(quarterly, "2027-02", { start: 0 })).toBe(40000);
      expect(needed(quarterly, "2027-03", { start: 0 })).toBe(13334);
    });
    it("asks nothing before the first window", () => {
      expect(needed(quarterly, "2026-08")).toBe(0);
      expect(needed(quarterly, "2026-01")).toBe(0);
    });
    it("lets leftovers from the previous period reduce the need", () => {
      expect(needed(quarterly, "2026-12", { start: 10000 })).toBe(10000); // 30000 / 3
      expect(needed(quarterly, "2026-12", { start: 40000 })).toBe(0);
      expect(needed(quarterly, "2026-12", { start: 50000 })).toBe(0);
    });
    it("raises the remaining installments after spending inside the window", () => {
      // Month 1 assigned 133.34 and spent 100: 33.34 left, 366.66 over two months.
      expect(needed(quarterly, "2026-10", { start: 3334 })).toBe(18333);
      expect(needed(quarterly, "2026-11", { start: 3334 + 18333 })).toBe(18333);
    });
    it("catches up an overspent start", () => {
      expect(needed(quarterly, "2026-10", { start: -4000 })).toBe(22000);
    });
    it("subtracts this month's assignment, never going negative", () => {
      expect(needed(quarterly, "2026-09", { assigned: 10000 })).toBe(3334);
      expect(needed(quarterly, "2026-09", { assigned: 20000 })).toBe(0);
    });
    it("spreads a yearly refill over 12 × N months", () => {
      const yearly: TargetDefinition = {
        ...quarterly,
        amount: 120000,
        unit: "years",
        count: 1,
        due: "2026-03-01",
      };
      expect(needed(yearly, "2025-04")).toBe(10000); // first window: 2025-04 .. 2026-03
      expect(needed(yearly, "2025-03")).toBe(0);
      expect(needed(yearly, "2026-03", { start: 110000 })).toBe(10000);
      expect(needed(yearly, "2026-04")).toBe(10000); // next window starts after the due month
      expect(needed({ ...yearly, count: 2 }, "2026-04")).toBe(5000);
      expect(needed({ ...yearly, count: 2 }, "2026-03", { start: 115000 })).toBe(5000);
    });
    it("uses only the month of the date", () => {
      const t: TargetDefinition = { ...quarterly, due: "2026-11-30" };
      expect(needed(t, "2026-09")).toBe(13334);
      expect(needed(t, "2026-08")).toBe(0);
    });
    it("turns the progress into 1/3, 2/3, 1 and funded once the installment is assigned", () => {
      const step = (start: number, assigned: number) =>
        targetStatus(
          quarterly,
          inputs({ start, assigned, available: start + assigned }),
          m("2026-10"),
        );
      expect(step(0, 13334).progress).toBeCloseTo(0.33, 2);
      expect(step(0, 13334)).toMatchObject({ needed: 6666, funded: false });
      expect(step(13334, 13333)).toMatchObject({ needed: 0, funded: true });
      expect(step(13334, 13333).progress).toBeCloseTo(0.67, 2);
    });
  });
  it("shows the balance as progress", () => {
    expect(targetProgress(monthly, inputs({ available: 12500 }), m("2026-11"))).toBe(0.25);
    expect(targetProgress(monthly, inputs({ available: -12500 }), m("2026-11"))).toBe(0);
  });
  it("counts what was spent as progress, so spending doesn't undo it", () => {
    const spent = inputs({ start: 0, assigned: 50000, activity: -30000, available: 20000 });
    expect(targetProgress(monthly, spent, m("2026-11"))).toBe(1);
    expect(targetStatus(monthly, spent, m("2026-11"))).toMatchObject({ funded: true, used: false });
    const partly = inputs({ assigned: 25000, activity: -5000, available: 20000 });
    expect(targetProgress(monthly, partly, m("2026-11"))).toBe(0.5);
  });
  it("is used when reached and everything is spent again", () => {
    const empty = inputs({ assigned: 50000, activity: -50000, available: 0 });
    expect(targetStatus(monthly, empty, m("2026-11"))).toMatchObject({
      progress: 1,
      funded: true,
      used: true,
    });
    // Nothing assigned and nothing spent is just unfunded, not used.
    expect(targetStatus(monthly, inputs(), m("2026-11")).used).toBe(false);
    // Not reached: spent 30 of 50 with 20 assigned is overspent, not used.
    const short = inputs({ assigned: 20000, activity: -20000, available: 0 });
    expect(targetStatus(monthly, short, m("2026-11")).used).toBe(false);
  });
  it("is funded when nothing is needed", () => {
    expect(targetStatus(monthly, inputs({ start: 50000 }), m("2026-11")).funded).toBe(true);
    expect(targetStatus(monthly, inputs({ start: 0 }), m("2026-11"))).toMatchObject({
      needed: 50000,
      funded: false,
    });
  });
});

describe("weekly refill", () => {
  // Fridays: 4 in 2026-11 (6, 13, 20, 27), 5 in 2027-01 (1, 8, 15, 22, 29).
  const weekly: TargetDefinition = {
    type: "refill",
    amount: 5000,
    unit: "weeks",
    count: 1,
    due: "2026-11-06",
  };
  it("needs the amount for every refill date of the month, minus the start", () => {
    expect(needed(weekly, "2026-11")).toBe(20000);
    expect(needed(weekly, "2027-01")).toBe(25000);
    expect(needed(weekly, "2026-11", { start: 7000 })).toBe(13000);
    expect(needed(weekly, "2027-01", { start: 7000 })).toBe(18000);
  });
  it("counts the dates backwards from the anchor too", () => {
    expect(needed(weekly, "2026-08")).toBe(20000); // Fridays 7, 14, 21, 28
  });
  it("catches up an overspent start", () => {
    expect(needed(weekly, "2026-11", { start: -3000 })).toBe(23000);
  });
  it("is never negative and subtracts what is assigned", () => {
    expect(needed(weekly, "2026-11", { start: 20000 })).toBe(0);
    expect(needed(weekly, "2026-11", { start: 90000 })).toBe(0);
    expect(needed(weekly, "2026-11", { start: 7000, assigned: 10000 })).toBe(3000);
    expect(needed(weekly, "2026-11", { start: 7000, assigned: 20000 })).toBe(0);
  });
  it("counts every N weeks", () => {
    const every2: TargetDefinition = { ...weekly, count: 2 };
    // 2026-11-06, 11-20, 12-04, 12-18, 2027-01-01, 01-15, 01-29
    expect(needed(every2, "2026-11")).toBe(10000);
    expect(needed(every2, "2026-12")).toBe(10000);
    expect(needed(every2, "2027-01")).toBe(15000);
    expect(needed(every2, "2027-02")).toBe(10000); // 02-12, 02-26
    expect(needed(every2, "2027-03", { start: 4000 })).toBe(6000); // 03-12, 03-26
  });
  it("needs nothing in a month without a refill date", () => {
    const every5: TargetDefinition = { ...weekly, count: 5 }; // 11-06, 12-11, 01-15, 02-19, 03-26
    expect(needed(every5, "2026-11")).toBe(5000);
    expect(needed(every5, "2026-12")).toBe(5000);
    const every9: TargetDefinition = { ...weekly, count: 9 }; // 11-06, 01-08, 03-12
    expect(needed(every9, "2026-12", { start: -1000 })).toBe(0);
    expect(needed(every9, "2027-01")).toBe(5000);
  });
  it("shows the balance against everything the month needs as progress", () => {
    expect(targetProgress(weekly, inputs({ available: 10000 }), m("2026-11"))).toBe(0.5);
    expect(targetProgress(weekly, inputs({ available: 10000 }), m("2027-01"))).toBe(0.4);
    expect(targetProgress(weekly, inputs({ available: 99999 }), m("2027-01"))).toBe(1);
    expect(targetProgress(weekly, inputs({ available: -5 }), m("2027-01"))).toBe(0);
    const every9: TargetDefinition = { ...weekly, count: 9 };
    expect(targetProgress(every9, inputs({ available: 100 }), m("2026-12"))).toBeNull();
  });
  it("is funded when nothing is needed", () => {
    expect(targetStatus(weekly, inputs({ start: 20000 }), m("2026-11")).funded).toBe(true);
    expect(targetStatus(weekly, inputs({ start: 0 }), m("2026-11"))).toMatchObject({
      needed: 20000,
      funded: false,
    });
  });
});

describe("distributeNeeded", () => {
  const needs = [
    { id: "a", needed: 3000 },
    { id: "b", needed: 0 },
    { id: "c", needed: 5000 },
    { id: "d", needed: 2000 },
  ];
  const run = (available: number) => [...distributeNeeded(needs, available)];

  it("fulfils everything with enough money, also exactly enough", () => {
    expect(run(20000)).toEqual([
      ["a", 3000],
      ["c", 5000],
      ["d", 2000],
    ]);
    expect(run(10000)).toEqual(run(20000));
  });

  it("gives the rest to the category where the money runs out, nothing below", () => {
    expect(run(5000)).toEqual([
      ["a", 3000],
      ["c", 2000],
    ]);
    expect(run(2000)).toEqual([["a", 2000]]);
  });

  it("distributes nothing without money", () => {
    expect(run(0)).toEqual([]);
    expect(run(-500)).toEqual([]);
  });
});
