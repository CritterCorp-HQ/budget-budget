import { describe, expect, it } from "vitest";
import { type BudgetData, categoryActivities, summarizeMonth } from "./budget.ts";

describe("categoryActivities (credit card payment categories)", () => {
  const card = { paymentCategoryId: "pay", isIncome: false };
  it("keeps the own category for accounts without a payment category", () => {
    const none = { paymentCategoryId: null, isIncome: false };
    expect(categoryActivities({ ...none, amount: -50, categoryId: "food" })).toEqual([
      { categoryId: "food", amount: -50 },
    ]);
    expect(categoryActivities({ ...none, amount: -5, categoryId: null })).toEqual([]);
    expect(
      categoryActivities({ ...none, amount: 100, categoryId: null, onBudgetTransfer: true }),
    ).toEqual([]);
  });
  it("moves spending and refunds into the payment category", () => {
    expect(categoryActivities({ ...card, amount: -50, categoryId: "food" })).toEqual([
      { categoryId: "food", amount: -50 },
      { categoryId: "pay", amount: 50 },
    ]);
    expect(categoryActivities({ ...card, amount: 20, categoryId: "food" })).toEqual([
      { categoryId: "food", amount: 20 },
      { categoryId: "pay", amount: -20 },
    ]);
  });
  it("leaves income, uncategorized lines and the payment category itself alone", () => {
    expect(categoryActivities({ ...card, amount: 70, categoryId: "inc", isIncome: true })).toEqual([
      { categoryId: "inc", amount: 70 },
    ]);
    expect(categoryActivities({ ...card, amount: -5, categoryId: null })).toEqual([]);
    expect(categoryActivities({ ...card, amount: -5, categoryId: "pay" })).toEqual([
      { categoryId: "pay", amount: -5 },
    ]);
  });
  it("reduces the payment category by a payment to the card and restores it for the reverse", () => {
    const transfer = { ...card, categoryId: null, onBudgetTransfer: true };
    expect(categoryActivities({ ...transfer, amount: 100 })).toEqual([
      { categoryId: "pay", amount: -100 },
    ]);
    expect(categoryActivities({ ...transfer, amount: -30 })).toEqual([
      { categoryId: "pay", amount: 30 },
    ]);
    expect(categoryActivities({ ...transfer, amount: 0 })).toEqual([]);
  });
  it("is order independent: the payment category collects the negated spending", () => {
    const lines = [
      { amount: -50, categoryId: "food" },
      { amount: -30, categoryId: "fuel" },
      { amount: 10, categoryId: "food" },
    ];
    const payment = (list: typeof lines) =>
      list
        .flatMap((l) => categoryActivities({ ...card, ...l }))
        .filter((a) => a.categoryId === "pay")
        .reduce((sum, a) => sum + a.amount, 0);
    expect(payment(lines)).toBe(70);
    expect(payment([...lines].reverse())).toBe(70);
  });
  it("leaves ready to assign and the total available unchanged", () => {
    const month = "2026-11";
    const base: BudgetData = {
      assigned: [{ categoryId: "food", month, amount: 400 }],
      activity: [{ categoryId: "food", month, amount: -50 }],
      income: [{ month, amount: 1000 }],
    };
    const moved: BudgetData = {
      ...base,
      activity: categoryActivities({ ...card, amount: -50, categoryId: "food" }).map((a) => ({
        ...a,
        month,
      })),
    };
    const before = summarizeMonth(base, month);
    const after = summarizeMonth(moved, month, ["pay"]);
    expect(after.readyToAssign).toBe(before.readyToAssign);
    expect(after.categories.pay?.available).toBe(50);
    expect(after.categories.food).toEqual(before.categories.food);
    expect(after.available - (after.categories.pay?.available ?? 0)).toBe(before.available);
  });
});

const empty: BudgetData = { assigned: [], activity: [], income: [] };

describe("summarizeMonth", () => {
  it("assigns income and leaves the rest ready to assign", () => {
    const data: BudgetData = {
      ...empty,
      income: [{ month: "2026-11", amount: 300000 }],
      assigned: [
        { categoryId: "rent", month: "2026-11", amount: 120000 },
        { categoryId: "food", month: "2026-11", amount: 40000 },
      ],
      activity: [{ categoryId: "food", month: "2026-11", amount: -12550 }],
    };
    const november = summarizeMonth(data, "2026-11");
    expect(november.categories).toEqual({
      rent: { assigned: 120000, activity: 0, available: 120000 },
      food: { assigned: 40000, activity: -12550, available: 27450 },
    });
    expect(november).toMatchObject({
      income: 300000,
      assigned: 160000,
      activity: -12550,
      available: 147450,
      overspent: 0,
      readyToAssign: 140000,
    });
  });

  it("rolls leftover money into the next month", () => {
    const data: BudgetData = {
      ...empty,
      assigned: [
        { categoryId: "food", month: "2026-10", amount: 40000 },
        { categoryId: "food", month: "2026-11", amount: 30000 },
      ],
      activity: [
        { categoryId: "food", month: "2026-10", amount: -35000 },
        { categoryId: "food", month: "2026-11", amount: -10000 },
      ],
    };
    expect(summarizeMonth(data, "2026-10").categories.food?.available).toBe(5000);
    expect(summarizeMonth(data, "2026-11").categories.food).toEqual({
      assigned: 30000,
      activity: -10000,
      available: 25000,
    });
  });

  it("keeps overspending negative in the category instead of touching ready to assign", () => {
    const data: BudgetData = {
      income: [{ month: "2026-10", amount: 50000 }],
      assigned: [{ categoryId: "food", month: "2026-10", amount: 20000 }],
      activity: [{ categoryId: "food", month: "2026-10", amount: -26000 }],
    };
    const october = summarizeMonth(data, "2026-10");
    expect(october.categories.food?.available).toBe(-6000);
    expect(october.overspent).toBe(-6000);
    expect(october.readyToAssign).toBe(30000);

    const november = summarizeMonth(data, "2026-11");
    expect(november.categories.food).toEqual({ assigned: 0, activity: 0, available: -6000 });
    expect(november.overspent).toBe(-6000);
    expect(november.readyToAssign).toBe(30000);
  });

  it("covers overspending by assigning in a later month", () => {
    const data: BudgetData = {
      income: [{ month: "2026-10", amount: 50000 }],
      assigned: [
        { categoryId: "food", month: "2026-10", amount: 20000 },
        { categoryId: "food", month: "2026-11", amount: 6000 },
      ],
      activity: [{ categoryId: "food", month: "2026-10", amount: -26000 }],
    };
    const november = summarizeMonth(data, "2026-11");
    expect(november.categories.food?.available).toBe(0);
    expect(november.overspent).toBe(0);
    expect(november.readyToAssign).toBe(24000);
  });

  it("lets assignments to future months reduce ready to assign right away", () => {
    const data: BudgetData = {
      ...empty,
      income: [{ month: "2026-11", amount: 300000 }],
      assigned: [
        { categoryId: "rent", month: "2026-11", amount: 120000 },
        { categoryId: "rent", month: "2026-12", amount: 120000 },
        { categoryId: "rent", month: "2027-01", amount: 60000 },
      ],
    };
    const november = summarizeMonth(data, "2026-11");
    expect(november.readyToAssign).toBe(0);
    expect(november.categories.rent?.available).toBe(120000);

    const january = summarizeMonth(data, "2027-01");
    expect(january.readyToAssign).toBe(0);
    expect(january.categories.rent).toEqual({ assigned: 60000, activity: 0, available: 300000 });
  });

  it("counts income only from the month it is dated in", () => {
    const data: BudgetData = {
      ...empty,
      income: [
        { month: "2026-11", amount: 100000 },
        { month: "2026-12", amount: 100000 },
      ],
      assigned: [{ categoryId: "rent", month: "2026-12", amount: 150000 }],
    };
    expect(summarizeMonth(data, "2026-11")).toMatchObject({
      income: 100000,
      readyToAssign: -50000,
    });
    expect(summarizeMonth(data, "2026-12")).toMatchObject({ income: 100000, readyToAssign: 50000 });
  });

  it("treats refunds as positive activity", () => {
    const data: BudgetData = {
      ...empty,
      assigned: [{ categoryId: "shopping", month: "2026-11", amount: 5000 }],
      activity: [
        { categoryId: "shopping", month: "2026-11", amount: -8000 },
        { categoryId: "shopping", month: "2026-11", amount: 8000 },
      ],
    };
    expect(summarizeMonth(data, "2026-11").categories.shopping).toEqual({
      assigned: 5000,
      activity: 0,
      available: 5000,
    });
  });

  it("lists categories without data and ignores months after the summary", () => {
    const data: BudgetData = {
      ...empty,
      assigned: [{ categoryId: "holiday", month: "2027-03", amount: 50000 }],
      activity: [{ categoryId: "holiday", month: "2027-03", amount: -50000 }],
    };
    const summary = summarizeMonth(data, "2026-11", ["rent"]);
    expect(summary.categories).toEqual({
      rent: { assigned: 0, activity: 0, available: 0 },
      holiday: { assigned: 0, activity: 0, available: 0 },
    });
    expect(summary.readyToAssign).toBe(-50000);
  });

  it("compares months across year boundaries", () => {
    const data: BudgetData = {
      ...empty,
      assigned: [
        { categoryId: "food", month: "2025-12", amount: 1000 },
        { categoryId: "food", month: "2026-01", amount: 2000 },
        { categoryId: "food", month: "2026-02", amount: 4000 },
      ],
    };
    expect(summarizeMonth(data, "2026-01").categories.food?.available).toBe(3000);
  });

  it("rejects totals beyond the safe integer range", () => {
    const data: BudgetData = {
      ...empty,
      income: [
        { month: "2026-11", amount: Number.MAX_SAFE_INTEGER },
        { month: "2026-11", amount: Number.MAX_SAFE_INTEGER },
      ],
    };
    expect(() => summarizeMonth(data, "2026-11")).toThrow(RangeError);
  });
});
