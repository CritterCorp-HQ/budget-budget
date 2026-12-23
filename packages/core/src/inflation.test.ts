import { describe, expect, it } from "vitest";
import {
  averageInflation,
  indexOutdated,
  priceRatio,
  realProjection,
  scaleByRatio,
  usableIndex,
} from "./inflation.ts";
import {
  activeTarget,
  historicalReturn,
  type InvestmentProjectionInput,
  impliedInflation,
  projectInvestment,
  realReturn,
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

describe("price index", () => {
  const index = [
    { month: "2025-10", value: 100 },
    { month: "2025-11", value: 110 },
    { month: "2026-10", value: 121 },
  ];
  const model = { rate: 2_000_000, index };

  it("takes a value as the 15th and interpolates geometrically by day", () => {
    expect(priceRatio(model, "2025-10-15", "2025-11-15")).toBeCloseTo(1.1, 12);
    // Half way between two values is their geometric mean.
    const half = priceRatio(model, "2025-10-15", "2025-10-30");
    expect(half).toBeCloseTo(1.1 ** (15 / 31), 12);
  });

  it("continues with the expected rate outside of its values", () => {
    expect(priceRatio(model, "2026-10-15", "2027-10-15")).toBeCloseTo(1.02, 12);
    expect(priceRatio(model, "2024-10-15", "2025-10-15")).toBeCloseTo(1.02, 12);
  });

  it("starts behind a gap of more than twelve months", () => {
    const gappy = [
      { month: "2020-01", value: 90 },
      { month: "2021-02", value: 95 },
      { month: "2022-04", value: 100 },
      { month: "2022-05", value: 101 },
    ];
    // Twelve missing months are bridged, thirteen are not.
    expect(usableIndex(gappy).map((v) => v.month)).toEqual(["2022-04", "2022-05"]);
    expect(usableIndex(gappy.slice(0, 2))).toHaveLength(2);
  });

  it("is outdated after more than twelve months", () => {
    expect(indexOutdated("2025-12", "2026-12-31")).toBe(false);
    expect(indexOutdated("2025-11", "2026-12-01")).toBe(true);
  });

  it("averages the last months, rounded to a tenth of a point", () => {
    expect(averageInflation(index, 12)).toBe(21_000_000);
    expect(averageInflation(index, 120)).toBeNull();
  });

  it("gives a money-weighted real return and the inflation that fits it", () => {
    const flows = [{ date: "2025-10-15", amount: 1_000_000 }];
    const prices = {
      rate: 0,
      index: [
        { month: "2025-10", value: 100 },
        { month: "2026-10", value: 102 },
      ],
    };
    const nominal = historicalReturn(flows, 1_050_000, "2026-10-15") ?? 0;
    const real = realReturn(flows, 1_050_000, "2026-10-15", prices) ?? 0;
    expect(nominal).toBe(5_000_000);
    expect(real).toBeCloseTo((1.05 / 1.02 - 1) * 1e8, -2);
    expect(impliedInflation(nominal, real)).toBeCloseTo(2_000_000, -2);
  });
});
