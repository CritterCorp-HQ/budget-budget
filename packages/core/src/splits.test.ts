import { describe, expect, it } from "vitest";
import { splitRemainder, validateSplit } from "./splits.ts";

describe("splitRemainder", () => {
  it("is what is left to distribute", () => {
    expect(splitRemainder(-5000, [{ amount: -3000 }])).toBe(-2000);
    expect(splitRemainder(-5000, [{ amount: -3000 }, { amount: -2000 }])).toBe(0);
    expect(splitRemainder(-5000, [])).toBe(-5000);
  });
  it("handles lines of the opposite sign (a refund inside a purchase)", () => {
    expect(splitRemainder(-1000, [{ amount: -1500 }, { amount: 500 }])).toBe(0);
  });
});

describe("validateSplit", () => {
  it("accepts lines that sum exactly to the total", () => {
    expect(validateSplit(-5000, [{ amount: -3000 }, { amount: -2000 }])).toBeNull();
    expect(validateSplit(0, [{ amount: -100 }, { amount: 100 }])).toBeNull();
  });
  it("needs at least two lines", () => {
    expect(validateSplit(-5000, [{ amount: -5000 }])).toBe("too_few_lines");
    expect(validateSplit(0, [])).toBe("too_few_lines");
  });
  it("rejects a sum that is off by one minor unit", () => {
    expect(validateSplit(-5000, [{ amount: -3000 }, { amount: -1999 }])).toBe("sum_mismatch");
  });
});
