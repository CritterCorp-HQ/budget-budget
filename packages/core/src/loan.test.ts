import { describe, expect, it } from "vitest";
import {
  aggregateProjection,
  annualRate,
  applyScenario,
  type BookingSchedule,
  bookingDateOnOrBefore,
  bookingDatesBetween,
  compareScenario,
  compareWithInvesting,
  days360,
  dueBookings,
  formatRatePercent,
  interestFor,
  MAX_PROJECTION_YEARS,
  mulDivRound,
  type ProjectionInput,
  parseRatePercent,
  previousBookingDate,
  projectLoan,
  wholeMonthsBetween,
} from "./loan.ts";

const monthly1st: BookingSchedule = { frequency: "monthly", day: 1 };

describe("rates", () => {
  it("parses and formats percentages without floats", () => {
    expect(parseRatePercent("3.45")).toBe(3_450_000);
    expect(parseRatePercent("0.000001")).toBe(1);
    expect(parseRatePercent("12")).toBe(12_000_000);
    expect(parseRatePercent("100")).toBe(100_000_000);
    expect(() => parseRatePercent("3.4567891")).toThrow(SyntaxError);
    expect(() => parseRatePercent("-1")).toThrow(SyntaxError);
    expect(() => parseRatePercent("100.1")).toThrow(RangeError);
    expect(formatRatePercent(3_450_000)).toBe("3.45");
    expect(formatRatePercent(3_450_000, ",")).toBe("3,45");
    expect(formatRatePercent(5_000_000)).toBe("5");
    expect(formatRatePercent(1)).toBe("0.000001");
    expect(formatRatePercent(0)).toBe("0");
  });

  it("counts a monthly rate twelve times", () => {
    expect(annualRate(3_450_000, "year")).toBe(3_450_000);
    expect(annualRate(250_000, "month")).toBe(3_000_000);
  });
});

describe("mulDivRound", () => {
  it("rounds half up", () => {
    expect(mulDivRound(5, 1, 2)).toBe(3);
    expect(mulDivRound(7, 1, 3)).toBe(2);
    expect(mulDivRound(-5, 1, 2)).toBe(-3);
    expect(mulDivRound(9_007_199_254_740_991, 3, 3)).toBe(9_007_199_254_740_991);
  });
});

describe("days360", () => {
  it("counts a full month as 30 days, whatever the calendar says", () => {
    expect(days360("2026-01-01", "2026-02-01")).toBe(30);
    expect(days360("2026-02-01", "2026-03-01")).toBe(30);
    expect(days360("2026-12-01", "2027-01-01")).toBe(30);
    expect(days360("2026-01-01", "2027-01-01")).toBe(360);
  });
  it("treats the 31st and the end of February as the 30th", () => {
    expect(days360("2026-01-31", "2026-02-28")).toBe(30);
    expect(days360("2026-02-28", "2026-03-01")).toBe(1);
    expect(days360("2026-01-31", "2026-03-31")).toBe(60);
    expect(days360("2026-01-05", "2026-01-31")).toBe(25);
  });
});

describe("interestFor", () => {
  it("is a twelfth of the yearly interest for a month", () => {
    // 10,000.00 at 3.45 % p.a.: 345.00 per year, 28.75 per month.
    expect(interestFor(1_000_000, 3_450_000, 30)).toBe(2875);
    expect(interestFor(1_000_000, 3_450_000, 360)).toBe(34_500);
  });
  it("rounds half up to the cent", () => {
    // 1,000.00 at 3.45 %: 2.875 per month -> 2.88; one cent less is 2.87 (2.8749..).
    expect(interestFor(100_000, 3_450_000, 30)).toBe(288);
    expect(interestFor(99_999, 3_450_000, 30)).toBe(287);
    expect(interestFor(1, 1_000_000, 30)).toBe(0);
  });
  it("never produces interest for nothing", () => {
    expect(interestFor(0, 3_000_000, 30)).toBe(0);
    expect(interestFor(-5, 3_000_000, 30)).toBe(0);
    expect(interestFor(1000, 0, 30)).toBe(0);
    expect(interestFor(1000, 3_000_000, 0)).toBe(0);
  });
  it("is exact for large debts and rates", () => {
    // The product exceeds 2^53, the result is still exact: 90e9 * 99.999999 % for a year.
    expect(interestFor(90_000_000_000, 99_999_999, 360)).toBe(89_999_999_100);
  });
});

describe("booking dates", () => {
  it("lists monthly dates on the day, clamped to short months", () => {
    expect(bookingDatesBetween(monthly1st, "2026-01-01", "2026-04-01")).toEqual([
      "2026-02-01",
      "2026-03-01",
      "2026-04-01",
    ]);
    expect(
      bookingDatesBetween({ frequency: "monthly", day: 31 }, "2026-01-01", "2026-04-30"),
    ).toEqual(["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]);
  });
  it("is calendar-aligned: quarterly in Jan/Apr/Jul/Oct, yearly in January", () => {
    expect(
      bookingDatesBetween({ frequency: "quarterly", day: 1 }, "2026-02-10", "2027-01-31"),
    ).toEqual(["2026-04-01", "2026-07-01", "2026-10-01", "2027-01-01"]);
    expect(
      bookingDatesBetween({ frequency: "yearly", day: 15 }, "2026-02-10", "2028-01-31"),
    ).toEqual(["2027-01-15", "2028-01-15"]);
  });
  it("excludes the start, includes the end", () => {
    expect(bookingDatesBetween(monthly1st, "2026-03-01", "2026-03-31")).toEqual([]);
    expect(bookingDatesBetween(monthly1st, "2026-02-28", "2026-03-01")).toEqual(["2026-03-01"]);
  });
  it("finds the previous and the latest date", () => {
    expect(previousBookingDate(monthly1st, "2026-03-01")).toBe("2026-02-01");
    expect(previousBookingDate(monthly1st, "2026-03-02")).toBe("2026-03-01");
    expect(previousBookingDate({ frequency: "quarterly", day: 1 }, "2026-04-01")).toBe(
      "2026-01-01",
    );
    expect(previousBookingDate({ frequency: "yearly", day: 1 }, "2026-01-01")).toBe("2025-01-01");
    expect(bookingDateOnOrBefore(monthly1st, "2026-03-01")).toBe("2026-03-01");
    expect(bookingDateOnOrBefore(monthly1st, "2026-03-20")).toBe("2026-03-01");
  });
});

describe("dueBookings", () => {
  it("counts the first period pro rata and the following ones in full months", () => {
    // Rate stored on the 12th: 19 days to the 1st (12th..1st), then full months.
    expect(dueBookings(monthly1st, "2026-10-12", "2026-12-15")).toEqual([
      { date: "2026-11-01", periodStart: "2026-10-12", days: 19 },
      { date: "2026-12-01", periodStart: "2026-11-01", days: 30 },
    ]);
  });
  it("counts a full period when the accrual starts on a booking date", () => {
    expect(dueBookings(monthly1st, "2026-10-01", "2026-11-01")).toEqual([
      { date: "2026-11-01", periodStart: "2026-10-01", days: 30 },
    ]);
  });
  it("uses 90 and 360 days for quarters and years", () => {
    expect(
      dueBookings({ frequency: "quarterly", day: 1 }, "2026-01-01", "2026-07-01").map(
        (d) => d.days,
      ),
    ).toEqual([90, 90]);
    expect(
      dueBookings({ frequency: "yearly", day: 1 }, "2026-01-01", "2027-01-01").map((d) => d.days),
    ).toEqual([360]);
  });
  it("catches up in order after a long pause", () => {
    const due = dueBookings(monthly1st, "2026-06-01", "2026-12-20");
    expect(due.map((d) => d.date)).toEqual([
      "2026-07-01",
      "2026-08-01",
      "2026-09-01",
      "2026-10-01",
      "2026-11-01",
      "2026-12-01",
    ]);
    expect(new Set(due.map((d) => d.days))).toEqual(new Set([30]));
  });
  it("goes by days after the booking day was changed", () => {
    expect(dueBookings({ frequency: "monthly", day: 15 }, "2026-01-01", "2026-02-20")).toEqual([
      { date: "2026-01-15", periodStart: "2026-01-01", days: 14 },
      { date: "2026-02-15", periodStart: "2026-01-15", days: 30 },
    ]);
  });
  it("is empty when nothing is due", () => {
    expect(dueBookings(monthly1st, "2026-10-01", "2026-10-31")).toEqual([]);
  });
});

const loan = (overrides: Partial<ProjectionInput> = {}): ProjectionInput => ({
  today: "2026-01-15",
  debt: 10_000_000,
  annualRate: 5_000_000,
  booking: monthly1st,
  accruedFrom: "2026-01-01",
  payment: { kind: "fixed", amount: 100_000, day: 1 },
  ...overrides,
});

describe("projectLoan", () => {
  it("books interest first, then pays, day by day", () => {
    const p = projectLoan(loan());
    const [first, second] = p.steps;
    // 100,000.00 at 5 %: the open period starts on a regular booking date, a full month:
    // 416.67 interest, then 1,000.00 paid.
    expect(first).toEqual({
      date: "2026-02-01",
      interest: 41_667,
      payment: 100_000,
      special: 0,
      debt: 10_000_000 + 41_667 - 100_000,
    });
    expect(second?.date).toBe("2026-03-01");
    expect(second?.interest).toBe(interestFor(first?.debt ?? 0, 5_000_000, 30));
  });

  it("starts from the interest accrued since the last booking", () => {
    const p = projectLoan(loan({ accruedFrom: "2026-01-14" }));
    expect(p.steps[0]?.interest).toBe(
      interestFor(10_000_000, 5_000_000, days360("2026-01-14", "2026-02-01")),
    );
  });

  it("never counts interest from before the latest regular booking date", () => {
    const p = projectLoan(loan({ accruedFrom: "2025-06-01" }));
    expect(p.steps[0]?.interest).toBe(41_667);
  });

  it("ends with a reduced last payment and balances: payments = debt + interest", () => {
    const p = projectLoan(loan());
    expect(p.neverEnds).toBe(false);
    expect(p.payoffDate).not.toBeNull();
    const last = p.steps.at(-1);
    expect(last?.debt).toBe(0);
    expect(last?.payment).toBeLessThanOrEqual(100_000);
    expect(p.totalPayments).toBe(10_000_000 + p.totalInterest);
    // About 130 months for 100k at 5 % with 1,000 a month.
    expect(p.steps.length).toBeGreaterThan(125);
    expect(p.steps.length).toBeLessThan(135);
    expect(p.steps.every((s, i) => i === 0 || s.debt < (p.steps[i - 1]?.debt ?? 0))).toBe(true);
  });

  it("warns and stops after 50 years when the payment doesn't cover the interest", () => {
    const p = projectLoan(loan({ payment: { kind: "fixed", amount: 40_000, day: 1 } }));
    expect(p.neverEnds).toBe(true);
    expect(p.payoffDate).toBeNull();
    const last = p.steps.at(-1)?.date ?? "";
    expect(last <= "2076-01-15").toBe(true);
    expect(wholeMonthsBetween("2026-01-15", last)).toBeGreaterThanOrEqual(
      MAX_PROJECTION_YEARS * 12 - 1,
    );
  });

  it("stops simulating a runaway debt before the numbers overflow", () => {
    const p = projectLoan(
      loan({ annualRate: 100_000_000, payment: { kind: "fixed", amount: 1, day: 1 } }),
    );
    expect(p.neverEnds).toBe(true);
    expect(Number.isSafeInteger(p.steps.at(-1)?.debt)).toBe(true);
  });

  it("handles a payment day other than the booking day", () => {
    const p = projectLoan(loan({ payment: { kind: "fixed", amount: 100_000, day: 15 } }));
    expect(p.steps.slice(0, 3).map((s) => [s.date, s.interest > 0, s.payment > 0])).toEqual([
      ["2026-02-01", true, false],
      ["2026-02-15", false, true],
      ["2026-03-01", true, false],
    ]);
  });

  it("clamps the payment day to short months", () => {
    const p = projectLoan(loan({ payment: { kind: "fixed", amount: 100_000, day: 31 } }));
    expect(
      p.steps
        .filter((s) => s.payment > 0)
        .slice(0, 3)
        .map((s) => s.date),
    ).toEqual(["2026-01-31", "2026-02-28", "2026-03-31"]);
  });

  it("pays a fixed principal plus the interest booked", () => {
    const p = projectLoan(loan({ payment: { kind: "principal", amount: 100_000, day: 1 } }));
    for (const step of p.steps.slice(0, 5)) {
      expect(step.payment).toBe(100_000 + step.interest);
    }
    // The debt goes down by exactly the principal: 100 months in all.
    expect(p.steps).toHaveLength(100);
    expect(p.steps.at(-1)?.debt).toBe(0);
    expect(p.steps[0]?.debt).toBe(10_000_000 - 100_000);
  });

  it("books quarterly interest and keeps paying monthly", () => {
    const p = projectLoan(loan({ booking: { frequency: "quarterly", day: 1 } }));
    const interestDates = p.steps.filter((s) => s.interest > 0).map((s) => s.date);
    expect(interestDates.slice(0, 3)).toEqual(["2026-04-01", "2026-07-01", "2026-10-01"]);
    expect(p.steps.slice(0, 3).map((s) => s.date)).toEqual([
      "2026-02-01",
      "2026-03-01",
      "2026-04-01",
    ]);
    // The period since the last quarter start (Jan 1) is 90 days on the debt of March 1st.
    expect(p.steps[2]?.interest).toBe(interestFor(p.steps[1]?.debt ?? 0, 5_000_000, 90));
  });

  it("applies a special repayment on its date, after the regular payment", () => {
    const base = projectLoan(loan());
    const special = projectLoan(loan({ specials: [{ date: "2026-03-01", amount: 2_000_000 }] }));
    const step = special.steps.find((s) => s.date === "2026-03-01");
    expect(step?.special).toBe(2_000_000);
    expect(step?.payment).toBe(100_000 + 2_000_000);
    expect(special.totalInterest).toBeLessThan(base.totalInterest);
    expect(special.steps.length).toBeLessThan(base.steps.length);
  });

  it("applies a special repayment of today before the first booking", () => {
    const p = projectLoan(loan({ specials: [{ date: "2026-01-15", amount: 1_000_000 }] }));
    expect(p.upfront).toBe(1_000_000);
    expect(p.steps[0]?.interest).toBe(interestFor(9_000_000, 5_000_000, 30));
    expect(p.totalPayments).toBe(10_000_000 + p.totalInterest);
  });

  it("caps a special repayment at the debt and finishes the loan", () => {
    const p = projectLoan(loan({ specials: [{ date: "2026-03-01", amount: 99_000_000 }] }));
    expect(p.payoffDate).toBe("2026-03-01");
    expect(p.steps.at(-1)?.debt).toBe(0);
    expect(p.totalPayments).toBe(10_000_000 + p.totalInterest);
  });

  it("has nothing to project without debt", () => {
    const p = projectLoan(loan({ debt: 0 }));
    expect(p.steps).toEqual([]);
    expect(p.payoffDate).toBeNull();
    expect(p.neverEnds).toBe(false);
    expect(projectLoan(loan({ debt: -500 })).steps).toEqual([]);
  });

  it("is interest free at a rate of zero", () => {
    const p = projectLoan(loan({ annualRate: 0, debt: 250_000 }));
    expect(p.steps.map((s) => s.payment)).toEqual([100_000, 100_000, 50_000]);
    expect(p.totalInterest).toBe(0);
    expect(p.payoffDate).toBe("2026-04-01");
  });
});

describe("aggregateProjection", () => {
  const p = projectLoan(loan());
  it("sums per month with principal = payment - interest", () => {
    const rows = aggregateProjection(p.steps, "month");
    expect(rows).toHaveLength(p.steps.length);
    expect(rows[0]).toEqual({
      key: "2026-02",
      payment: 100_000,
      interest: 41_667,
      principal: 58_333,
      debt: 10_000_000 + 41_667 - 100_000,
    });
  });
  it("sums per year and keeps the debt at the end of the year", () => {
    const rows = aggregateProjection(p.steps, "year");
    expect(rows[0]?.key).toBe("2026");
    expect(rows[0]?.payment).toBe(11 * 100_000);
    expect(rows[0]?.debt).toBe(p.steps.filter((s) => s.date.startsWith("2026")).at(-1)?.debt);
    expect(rows.reduce((sum, r) => sum + r.interest, 0)).toBe(p.totalInterest);
    expect(rows.reduce((sum, r) => sum + r.principal, 0)).toBe(10_000_000);
  });
  it("has months without interest for a quarterly booking", () => {
    const quarterly = projectLoan(loan({ booking: { frequency: "quarterly", day: 1 } }));
    expect(aggregateProjection(quarterly.steps, "month")[0]?.interest).toBe(0);
  });
});

describe("planner", () => {
  const current = projectLoan(loan());
  it("shortens the term and saves interest with a special repayment", () => {
    const scenario = projectLoan(
      applyScenario(loan(), { special: { date: "2026-02-01", amount: 3_000_000 } }),
    );
    const diff = compareScenario(current, scenario);
    expect(diff.interestSaved).toBeGreaterThan(0);
    expect(diff.monthsSaved).toBeGreaterThan(24);
  });
  it("takes a higher monthly payment (or principal)", () => {
    const scenario = projectLoan(applyScenario(loan(), { amount: 150_000 }));
    expect(scenario.steps.length).toBeLessThan(current.steps.length);
    expect(compareScenario(current, scenario).interestSaved).toBeGreaterThan(0);
    const principal = loan({ payment: { kind: "principal", amount: 100_000, day: 1 } });
    expect(projectLoan(applyScenario(principal, { amount: 200_000 })).steps).toHaveLength(50);
  });
  it("combines both and leaves the current plan untouched", () => {
    const both = applyScenario(loan(), {
      special: { date: "2026-06-01", amount: 1_000_000 },
      amount: 120_000,
    });
    expect(both.payment.amount).toBe(120_000);
    expect(both.specials).toHaveLength(1);
    expect(loan().payment.amount).toBe(100_000);
  });
  it("reports no saved time when a plan never ends", () => {
    const stuck = projectLoan(loan({ payment: { kind: "fixed", amount: 10_000, day: 1 } }));
    expect(compareScenario(stuck, current).monthsSaved).toBeNull();
  });
  it("counts whole months", () => {
    expect(wholeMonthsBetween("2026-01-15", "2026-03-14")).toBe(1);
    expect(wholeMonthsBetween("2026-01-15", "2026-03-15")).toBe(2);
    expect(wholeMonthsBetween("2026-12-31", "2027-12-31")).toBe(12);
  });
});

describe("compareWithInvesting", () => {
  const input = loan();
  const current = projectLoan(input);
  const scenario = projectLoan(
    applyScenario(input, { special: { date: "2026-01-15", amount: 3_000_000 } }),
  );
  const compare = (returnRate: number, taxRate = 26_375_000) =>
    compareWithInvesting({ today: input.today, current, scenario, returnRate, taxRate });

  it("compares at the payoff date of the current plan", () => {
    const result = compare(5_000_000);
    expect(result?.atDate).toBe(current.payoffDate);
    expect(result?.series.at(-1)?.month).toBe(current.payoffDate?.slice(0, 7));
  });

  it("invests the special repayment on one side and the freed payments on the other", () => {
    const result = compare(0, 0);
    expect(result?.invest.invested).toBe(3_000_000);
    const freed = current.steps
      .filter((s) => scenario.payoffDate !== null && s.date > scenario.payoffDate)
      .reduce((sum, s) => sum + s.payment, 0);
    expect(result?.repay.invested).toBeGreaterThanOrEqual(freed);
    expect(result?.difference).toBe((result?.repay.value ?? 0) - (result?.invest.value ?? 0));
    // At 0 % repaying always wins: it saved interest.
    expect(result?.difference).toBeGreaterThan(0);
  });

  it("favours investing when the return is far above the loan rate", () => {
    expect(compare(12_000_000, 0)?.difference).toBeLessThan(0);
    expect(compare(1_000_000)?.difference).toBeGreaterThan(0);
  });

  it("deducts the tax on the gain only", () => {
    const untaxed = compare(8_000_000, 0);
    const taxed = compare(8_000_000, 26_375_000);
    const gain = (untaxed?.invest.value ?? 0) - (untaxed?.invest.invested ?? 0);
    expect(gain).toBeGreaterThan(0);
    expect((untaxed?.invest.value ?? 0) - (taxed?.invest.value ?? 0)).toBe(
      mulDivRound(gain, 26_375_000, 100_000_000),
    );
    // Without a gain there is no tax.
    expect(compare(0)?.invest.value).toBe(compare(0, 0)?.invest.value);
  });

  it("compounds monthly", () => {
    const result = compare(12_000_000, 0);
    const months = current.payoffDate ? wholeMonthsBetween(input.today, current.payoffDate) : 0;
    // 3,000,000 invested in the first month earns 1 % for each month after it.
    const expected = 3_000_000 * 1.01 ** (months + 1);
    expect(result?.invest.value).toBeGreaterThan(expected * 0.98);
    expect(result?.invest.value).toBeLessThan(expected * 1.02);
  });

  it("lets option B invest a higher monthly payment's extra, and A the freed ones", () => {
    const raised = projectLoan(applyScenario(input, { amount: 150_000 }));
    const result = compareWithInvesting({
      today: input.today,
      current,
      scenario: raised,
      returnRate: 0,
      taxRate: 0,
    });
    expect(result?.invest.invested).toBeGreaterThan(0);
    expect(result?.repay.invested).toBeGreaterThan(0);
  });

  it("is not available when a plan never ends", () => {
    const stuck = projectLoan(loan({ payment: { kind: "fixed", amount: 10_000, day: 1 } }));
    const base = { today: input.today, returnRate: 0, taxRate: 0 };
    expect(compareWithInvesting({ ...base, current: stuck, scenario })).toBeNull();
    expect(compareWithInvesting({ ...base, current, scenario: stuck })).toBeNull();
  });
});
