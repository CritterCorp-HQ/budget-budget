import { describe, expect, it } from "vitest";
import { priceRatio, realProjection, scaleByRatio } from "./inflation.ts";
import {
  activeTarget,
  type InvestmentProjectionInput,
  projectInvestment,
  targetAmountOn,
} from "./investment.ts";

const two = { rate: 2_000_000 };

const input: InvestmentProjectionInput = {
  today: "2026-10-12",
  balance: 1_000_000,
  contributed: 1_000_000,
  rate: 5_000_000,
  booking: { frequency: "monthly", day: 1 },
  accruedFrom: "2026-10-01",
  savings: { amount: 10_000, day: 1 },
  target: { kind: "default" },
  inflation: two,
};

describe("priceRatio", () => {
  it("compounds the yearly rate by day, forwards and backwards", () => {
    expect(priceRatio(two, "2026-10-12", "2027-10-12")).toBeCloseTo(1.02, 12);
    expect(priceRatio(two, "2027-10-12", "2026-10-12")).toBeCloseTo(1 / 1.02, 12);
    expect(priceRatio({ rate: 0 }, "2026-10-12", "2046-10-12")).toBe(1);
  });

  it("converts amounts half up, away from zero", () => {
    expect(scaleByRatio(100, 1.005)).toBe(101);
    expect(scaleByRatio(-100, 1.005)).toBe(-101);
    expect(scaleByRatio(100, 1)).toBe(100);
  });
});

describe("target in purchasing power", () => {
  const target = { kind: "amount", amount: 1_010_000, priceBasis: "2025-10-12" } as const;

  it("grows with inflation from the price basis", () => {
    expect(targetAmountOn(target, "2025-10-12", two)).toBe(1_010_000);
    expect(targetAmountOn(target, "2026-10-12", two)).toBe(1_030_200);
    expect(targetAmountOn({ amount: 1_010_000 }, "2046-10-12", two)).toBe(1_010_000);
  });

  it("is reached against the carried amount, not the entered one", () => {
    expect(activeTarget(target, "2026-10-12", 1_020_000, two)).toEqual(target);
    expect(activeTarget(target, "2026-10-12", 1_030_200, two)).toEqual({ kind: "default" });
  });

  it("is reached later than the nominal amount", () => {
    const nominal = projectInvestment({ ...input, target: { kind: "amount", amount: 2_000_000 } });
    const real = projectInvestment({
      ...input,
      target: { kind: "amount", amount: 2_000_000, priceBasis: input.today },
    });
    expect((real.reachedDate ?? "") > (nominal.reachedDate ?? "")).toBe(true);
    expect(real.endValue).toBeGreaterThanOrEqual(
      targetAmountOn({ amount: 2_000_000, priceBasis: input.today }, real.endDate, two),
    );
  });
});

describe("realProjection", () => {
  const flows = [{ date: "2025-10-12", amount: 1_000_000 }];
  const start = { today: input.today, balance: input.balance, contributions: flows };

  it("converts each contribution from its own date and keeps the sums exact", () => {
    const nominal = projectInvestment(input);
    const { projection, contributed } = realProjection(nominal, start, two);
    expect(contributed).toBe(1_020_000);
    expect(projection.endValue).toBe(
      scaleByRatio(nominal.endValue, priceRatio(two, nominal.endDate, input.today)),
    );
    expect(input.balance + projection.addedContribution + projection.addedGain).toBe(
      projection.endValue,
    );
    expect(projection.endDate).toBe(nominal.endDate);
  });

  it("shows a negative gain when the return stays below inflation", () => {
    const { projection } = realProjection(
      projectInvestment({ ...input, rate: 1_000_000 }),
      start,
      two,
    );
    expect(projection.addedGain).toBeLessThan(0);
  });
});
