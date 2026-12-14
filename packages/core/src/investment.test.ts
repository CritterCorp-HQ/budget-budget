import { describe, expect, it } from "vitest";
import {
  activeTarget,
  aggregateInvestment,
  applyInvestmentScenario,
  compareInvestmentScenario,
  historicalReturn,
  type InvestmentProjectionInput,
  periodFactor,
  projectInvestment,
  returnFor,
} from "./investment.ts";

const base: InvestmentProjectionInput = {
  today: "2026-10-12",
  balance: 1_000_000,
  contributed: 900_000,
  rate: 5_000_000,
  booking: { frequency: "monthly", day: 1 },
  accruedFrom: "2026-10-01",
  savings: { amount: 0, day: 1 },
  target: { kind: "default" },
};

describe("returnFor", () => {
  it("compounds to the effective yearly rate whatever the frequency", () => {
    // Twelve monthly bookings of 5 % effective p.a. give 5 % in the year (±1 cent per rounding).
    let balance = 1_000_000;
    for (let i = 0; i < 12; i++) balance += returnFor(balance, 5_000_000, 30);
    expect(Math.abs(balance - 1_050_000)).toBeLessThanOrEqual(6);
    expect(returnFor(1_000_000, 5_000_000, 360)).toBe(50_000);
    expect(returnFor(1_000_000, 5_000_000, 90) * 4).toBeLessThanOrEqual(50_000);
  });

  it("rounds half up and ignores empty balances and periods", () => {
    expect(returnFor(0, 5_000_000, 30)).toBe(0);
    expect(returnFor(-100, 5_000_000, 30)).toBe(0);
    expect(returnFor(100, 5_000_000, 0)).toBe(0);
    expect(returnFor(1_000_000, 0, 30)).toBe(0);
    expect(returnFor(1_000_000, -10_000_000, 360)).toBe(-100_000);
    expect(periodFactor(-100_000_000, 30)).toBe(0n);
  });
});

describe("historicalReturn", () => {
  it("is null with less than twelve months or no contribution", () => {
    expect(historicalReturn([{ date: "2026-05-01", amount: 1000 }], 1100, "2026-10-12")).toBeNull();
    expect(historicalReturn([], 0, "2026-10-12")).toBeNull();
  });

  it("finds the money-weighted rate", () => {
    const flows = [{ date: "2024-10-12", amount: 100_000 }];
    // 100.000 grows 10 % per year for two years.
    const rate = historicalReturn(flows, 121_000, "2026-10-12");
    expect(rate).not.toBeNull();
    expect(Math.abs((rate ?? 0) - 10_000_000)).toBeLessThan(20_000);
  });

  it("weights flows by time", () => {
    const flows = [
      { date: "2025-01-01", amount: 100_000 },
      { date: "2026-01-01", amount: 100_000 },
    ];
    const rate = historicalReturn(flows, 220_000, "2026-10-12") ?? 0;
    expect(rate).toBeGreaterThan(5_000_000);
    expect(rate).toBeLessThan(20_000_000);
  });
});

describe("projectInvestment", () => {
  it("accrues the open period into the first booking and then compounds", () => {
    const projection = projectInvestment(base);
    const first = projection.steps[0];
    expect(first?.date).toBe("2026-11-01");
    // 1 Oct → 1 Nov, a regular month on the balance of the day before.
    expect(first?.gain).toBe(returnFor(1_000_000, 5_000_000, 30));
    expect(projection.endDate).toBe("2031-10-12");
    expect(projection.endValue).toBe(1_000_000 + projection.addedGain);
  });

  it("books the return before the savings of the same day", () => {
    const projection = projectInvestment({ ...base, savings: { amount: 100_000, day: 1 } });
    const first = projection.steps[0];
    expect(first?.contribution).toBe(100_000);
    expect(first?.gain).toBe(returnFor(1_000_000, 5_000_000, 30));
  });

  it("has no return without a rate", () => {
    const projection = projectInvestment({
      ...base,
      rate: null,
      savings: { amount: 1000, day: 1 },
    });
    expect(projection.addedGain).toBe(0);
    expect(projection.endValue).toBe(1_000_000 + projection.addedContribution);
  });

  it("stops at the day an amount is reached", () => {
    const projection = projectInvestment({
      ...base,
      rate: 0,
      savings: { amount: 100_000, day: 1 },
      target: { kind: "amount", amount: 1_300_000 },
    });
    expect(projection.reachedDate).toBe("2027-01-01");
    expect(projection.steps.at(-1)?.value).toBe(1_300_000);
  });

  it("reports an amount that is never reached", () => {
    const projection = projectInvestment({
      ...base,
      rate: 0,
      target: { kind: "amount", amount: 2_000_000 },
    });
    expect(projection.reachedDate).toBeNull();
    expect(projection.endDate >= "2076-10-01").toBe(true);
  });

  it("projects to a fixed end date and falls back once it has passed", () => {
    const projection = projectInvestment({ ...base, target: { kind: "date", date: "2028-03-15" } });
    expect(projection.endDate).toBe("2028-03-15");
    expect(activeTarget({ kind: "date", date: "2026-10-12" }, "2026-10-12", 0)).toEqual({
      kind: "default",
    });
    expect(activeTarget({ kind: "amount", amount: 500 }, "2026-10-12", 500)).toEqual({
      kind: "default",
    });
  });

  it("doesn't withdraw more than there is", () => {
    const projection = projectInvestment({
      ...base,
      oneOffs: [{ date: "2026-12-24", amount: -5_000_000 }],
    });
    const step = projection.steps.find((s) => s.date === "2026-12-24");
    expect(step?.value).toBe(0);
  });
});

describe("simulator", () => {
  it("compares a one-off payment and a new savings rate with the plan", () => {
    const plan = projectInvestment(base);
    const scenario = projectInvestment(
      applyInvestmentScenario(base, { oneOff: { date: "2026-10-20", amount: 100_000 } }),
    );
    const diff = compareInvestmentScenario(plan, scenario, base.balance);
    expect(diff.value).toBeGreaterThan(100_000);
    expect(diff.gain).toBeGreaterThan(0);

    const saving = projectInvestment(
      applyInvestmentScenario(base, { savings: { amount: 10_000, from: "2027-01-01" } }),
    );
    expect(saving.addedContribution).toBe(10_000 * 58);
  });

  it("tells how much earlier an amount is reached", () => {
    const input = {
      ...base,
      rate: 0,
      savings: { amount: 100_000, day: 1 },
      target: { kind: "amount", amount: 2_000_000 },
    } as const;
    const plan = projectInvestment(input);
    const faster = projectInvestment(
      applyInvestmentScenario(input, { oneOff: { date: "2026-10-20", amount: 300_000 } }),
    );
    expect(compareInvestmentScenario(plan, faster, base.balance).monthsEarlier).toBe(3);
  });
});

describe("aggregateInvestment", () => {
  it("sums per month and year on top of today's contributions and gain", () => {
    const projection = projectInvestment({ ...base, savings: { amount: 100_000, day: 1 } });
    const months = aggregateInvestment(projection.steps, "month", base);
    expect(months[0]?.key).toBe("2026-11");
    expect(months[0]?.cumContribution).toBe(1_000_000);
    const last = months.at(-1);
    expect(last?.cumContribution).toBe(900_000 + projection.addedContribution);
    expect((last?.cumContribution ?? 0) + (last?.cumGain ?? 0)).toBe(last?.value);
    const years = aggregateInvestment(projection.steps, "year", base);
    expect(years[0]?.key).toBe("2026");
    expect(years[0]?.contribution).toBe(200_000);
  });
});
