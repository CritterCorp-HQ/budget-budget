import { describe, expect, it } from "vitest";
import { needsReview, transferCategoryAllowed } from "./transfers.ts";

describe("transferCategoryAllowed", () => {
  it("allows a category only on the on-budget half of a transfer to a tracking account", () => {
    expect(transferCategoryAllowed(true, false)).toBe(true);
    expect(transferCategoryAllowed(true, true)).toBe(false);
    expect(transferCategoryAllowed(false, true)).toBe(false);
    expect(transferCategoryAllowed(false, false)).toBe(false);
  });
});

describe("needsReview", () => {
  const base = { onBudget: true, approved: true, categoryId: null, transfer: null };
  it("never reviews tracking accounts", () => {
    expect(needsReview({ ...base, onBudget: false, approved: false })).toBe(false);
  });
  it("reviews unapproved and uncategorized transactions", () => {
    expect(needsReview(base)).toBe(true);
    expect(needsReview({ ...base, categoryId: "c", approved: false })).toBe(true);
    expect(needsReview({ ...base, categoryId: "c" })).toBe(false);
  });
  it("needs no category for a transfer between on-budget accounts, but approval", () => {
    const transfer = { otherOnBudget: true };
    expect(needsReview({ ...base, transfer })).toBe(false);
    expect(needsReview({ ...base, transfer, approved: false })).toBe(true);
  });
  it("wants a category for a transfer to a tracking account", () => {
    const transfer = { otherOnBudget: false };
    expect(needsReview({ ...base, transfer })).toBe(true);
    expect(needsReview({ ...base, transfer, categoryId: "c" })).toBe(false);
  });
  it("reviews a split only while unapproved or with an uncategorized line", () => {
    const split = { ...base, splits: [{ categoryId: "a" }, { categoryId: "b" }] };
    expect(needsReview(split)).toBe(false);
    expect(needsReview({ ...split, approved: false })).toBe(true);
    expect(needsReview({ ...split, splits: [{ categoryId: "a" }, { categoryId: null }] })).toBe(
      true,
    );
  });
});
