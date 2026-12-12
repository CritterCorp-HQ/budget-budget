import { projectLoan } from "@budget-budget/core";
import { describe, expect, it } from "vitest";
import { defaultResolution, monthlyPayment, projectionInput, schedulesAvailable } from "./model.ts";
import { parsePercentInput, rateDisplayText, rateInputText } from "./percent.ts";
import type { LoanTerms, LoanView } from "./queries.ts";

const terms = (overrides: Partial<LoanTerms> = {}): LoanTerms => ({
  interestRate: 3_450_000,
  ratePeriod: "year",
  bookingFrequency: "monthly",
  bookingDay: 1,
  autoBooking: true,
  paymentMode: "annuity",
  paymentAmount: 50_000,
  paymentDay: 5,
  accrualStart: "2026-10-12",
  ...overrides,
});
const noSchedules: LoanView["schedules"] = { monthly: [], total: 0, day: null, otherCount: 0 };
const schedules: LoanView["schedules"] = {
  monthly: [{ id: "s", amount: 40_000, nextDate: "2026-11-15" }],
  total: 40_000,
  day: 15,
  otherCount: 0,
};
const view = (overrides: Partial<LoanView> = {}): LoanView => ({
  today: "2026-10-12",
  closed: false,
  bankLinked: false,
  balance: -1_000_000,
  accruedFrom: "2026-10-12",
  terms: terms(),
  schedules: noSchedules,
  ...overrides,
});

describe("monthlyPayment", () => {
  it("reads annuity and principal from the terms", () => {
    expect(monthlyPayment(terms(), noSchedules)).toEqual({ kind: "fixed", amount: 50_000, day: 5 });
    expect(monthlyPayment(terms({ paymentMode: "principal" }), noSchedules)).toEqual({
      kind: "principal",
      amount: 50_000,
      day: 5,
    });
  });
  it("sums the schedules in that mode", () => {
    const fromSchedules = terms({ paymentMode: "schedules", paymentAmount: null });
    expect(monthlyPayment(fromSchedules, schedules)).toEqual({
      kind: "fixed",
      amount: 40_000,
      day: 15,
    });
  });
  it("has no payment when the schedules are gone or mixed", () => {
    const fromSchedules = terms({ paymentMode: "schedules", paymentAmount: null });
    expect(monthlyPayment(fromSchedules, noSchedules)).toBeNull();
    expect(monthlyPayment(fromSchedules, { ...schedules, otherCount: 1 })).toBeNull();
    expect(schedulesAvailable({ ...schedules, otherCount: 1 })).toBe(false);
    expect(schedulesAvailable(schedules)).toBe(true);
  });
});

describe("projectionInput", () => {
  it("turns the view into the projection's input", () => {
    expect(projectionInput(view())).toEqual({
      today: "2026-10-12",
      debt: 1_000_000,
      annualRate: 3_450_000,
      booking: { frequency: "monthly", day: 1 },
      accruedFrom: "2026-10-12",
      payment: { kind: "fixed", amount: 50_000, day: 5 },
    });
  });
  it("counts a monthly rate twelve times", () => {
    expect(
      projectionInput(view({ terms: terms({ ratePeriod: "month", interestRate: 250_000 }) }))
        ?.annualRate,
    ).toBe(3_000_000);
  });
  it("has no input without terms or payment, and no debt below zero", () => {
    expect(projectionInput(view({ terms: null }))).toBeNull();
    expect(projectionInput(view({ terms: terms({ paymentMode: "schedules" }) }))).toBeNull();
    expect(projectionInput(view({ balance: 5_000 }))?.debt).toBe(0);
  });
});

describe("defaultResolution", () => {
  const today = "2026-10-12";
  const run = (debt: number) => {
    const input = projectionInput(view({ balance: -debt }));
    if (!input) throw new Error("no input");
    return defaultResolution(today, projectLoan(input));
  };
  it("is monthly for up to five years and yearly beyond", () => {
    expect(run(1_000_000)).toBe("month"); // about 21 months
    expect(run(3_000_000)).toBe("year"); // about 66 months
  });
  it("is yearly for a loan that never ends", () => {
    const input = projectionInput(view({ terms: terms({ paymentAmount: 100 }) }));
    if (!input) throw new Error("no input");
    expect(defaultResolution(today, projectLoan(input))).toBe("year");
  });
});

describe("percent input", () => {
  it("reads and writes rates in the locale", () => {
    expect(parsePercentInput("3,45", "de")).toBe(3_450_000);
    expect(parsePercentInput("3.45 %", "en")).toBe(3_450_000);
    expect(parsePercentInput("26,375", "de")).toBe(26_375_000);
    expect(() => parsePercentInput("abc", "de")).toThrow();
    expect(() => parsePercentInput("-1", "de")).toThrow();
    expect(rateInputText(3_450_000, "de")).toBe("3,45");
    expect(rateInputText(3_450_000, "en")).toBe("3.45");
    expect(rateDisplayText(3_450_000, "de")).toBe("3,45");
    expect(rateDisplayText(5_000_000, "de")).toBe("5");
  });
});
