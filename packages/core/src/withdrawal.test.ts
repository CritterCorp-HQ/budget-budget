import { describe, expect, it } from "vitest";
import {
  grossForNet,
  planWithdrawals,
  type TaxSettings,
  taxFraction,
  type WithdrawalInput,
  withdrawalForYears,
  withdrawalYears,
} from "./withdrawal.ts";

const equity: TaxSettings = { kind: "equity", churchTax: 0, allowance: 0, baseRate: 0 };

const input = (over: Partial<WithdrawalInput> = {}): WithdrawalInput => ({
  start: "2027-01-01",
  value: 1_200_000,
  basis: 1_200_000,
  rate: 0,
  net: 100_000,
  increase: 0,
  tax: equity,
  ...over,
});

describe("taxFraction", () => {
  const percent = (church: 0 | 8 | 9) => {
    const { numerator, denominator } = taxFraction(church);
    return Number(((100 * numerator) / denominator).toFixed(3));
  };
  it("matches the known combined rates", () => {
    expect([percent(0), percent(8), percent(9)]).toEqual([26.375, 27.819, 27.995]);
  });
});

describe("grossForNet", () => {
  it("sells the net amount without a gain", () => {
    expect(grossForNet(100_000, 500_000, 0, 0, equity)).toBe(100_000);
  });
  it("grosses up for the tax on the gain share after the partial exemption", () => {
    // half is gain, 70 % of it taxable: 35 % × 26.375 % = 9.23125 % of the sale
    expect(grossForNet(100_000, 500_000, 250_000, 0, equity)).toBe(110_170);
  });
  it("sells the net amount while the allowance covers the taxable gain", () => {
    expect(grossForNet(100_000, 500_000, 250_000, 35_000, equity)).toBe(100_000);
  });
});

describe("planWithdrawals", () => {
  it("uses the money up month by month without return and gain", () => {
    const plan = planWithdrawals(input());
    expect(plan).toMatchObject({ months: 12, depleted: true, totalNet: 1_200_000, totalTax: 0 });
    expect(plan.steps.at(-1)).toMatchObject({ date: "2027-12-01", value: 0 });
  });

  it("pays the rest, taxed, in the month the money runs out", () => {
    const plan = planWithdrawals(input({ value: 250_000, basis: 0, tax: equity }));
    expect(plan.months).toBe(2);
    const last = plan.steps.at(-1);
    expect(last?.value).toBe(0);
    expect(last && last.net + last.tax).toBe(last?.gross);
    expect(last?.net).toBeLessThan(100_000);
  });

  it("taxes only the gain share and keeps the allowance per calendar year", () => {
    const tax = { ...equity, allowance: 70_000 };
    const plan = planWithdrawals(
      input({ start: "2027-11-01", value: 10_000_000, basis: 0, tax }),
      3,
    );
    // 70 000 of each sale of 100 000 is taxable: covered once per year.
    expect(plan.steps.map((s) => s.tax > 0)).toEqual([false, true, false]);
  });

  it("taxes interest when it is credited, not the withdrawal", () => {
    const tax: TaxSettings = { kind: "interest", churchTax: 0, allowance: 0, baseRate: 0 };
    const plan = planWithdrawals(input({ basis: 0, rate: 12_000_000, tax }), 2);
    expect(plan.steps[0]).toMatchObject({ tax: 0, gross: 100_000 });
    const second = plan.steps[1];
    expect(second?.gain).toBeGreaterThan(0);
    expect(second?.tax).toBe(Math.round(((second?.gain ?? 0) * 26.375) / 100));
    expect(second?.gross).toBe(100_000);
  });

  it("charges the Vorabpauschale in January and adds it to the basis", () => {
    const start = input({
      value: 100_000_000,
      basis: 100_000_000,
      rate: 6_000_000,
      net: 0,
      tax: { ...equity, baseRate: 3_000_000 },
    });
    const plan = planWithdrawals(start, 13);
    const january = plan.steps.at(-1);
    // 1 000 000.00 × 3 % × 70 % × 11/12 (the plan started in January), 70 % taxable, 26.375 %
    expect(january?.tax).toBe(355_403);
    expect(plan.totalTax).toBe(355_403);
  });

  it("has no Vorabpauschale without a gain", () => {
    const tax = { ...equity, baseRate: 3_000_000 };
    expect(planWithdrawals(input({ net: 0, tax }), 24).totalTax).toBe(0);
  });

  it("raises the amount once a year", () => {
    const plan = planWithdrawals(input({ value: 10_000_000, increase: 2_000_000 }), 13);
    expect(plan.steps[11]?.net).toBe(100_000);
    expect(plan.steps[12]?.net).toBe(102_000);
  });

  it("stops at the horizon when the return carries the withdrawals", () => {
    const plan = planWithdrawals(input({ value: 100_000_000, net: 1_000, rate: 5_000_000 }));
    expect(plan).toMatchObject({ months: 720, depleted: false });
  });
});

describe("withdrawalForYears", () => {
  it("finds the highest amount that lasts", () => {
    expect(withdrawalForYears(input(), 1)).toBe(100_000);
    expect(withdrawalForYears(input(), 2)).toBe(50_000);
  });
  it("is lower with taxes", () => {
    const taxed = withdrawalForYears(input({ basis: 0 }), 1);
    expect(taxed).toBeLessThan(100_000);
    expect(planWithdrawals(input({ basis: 0, net: taxed })).months).toBeGreaterThanOrEqual(12);
  });
  it("is 0 without money", () => {
    expect(withdrawalForYears(input({ value: 0 }), 5)).toBe(0);
  });
});

describe("withdrawalYears", () => {
  it("sums per calendar year", () => {
    const plan = planWithdrawals(input({ start: "2027-11-01" }), 3);
    expect(withdrawalYears(plan.steps)).toEqual([
      { year: "2027", net: 200_000, tax: 0, gain: 0, value: 1_000_000 },
      { year: "2028", net: 100_000, tax: 0, gain: 0, value: 900_000 },
    ]);
  });
});
