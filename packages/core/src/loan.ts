/**
 * Loan accounts (docs/adr/0029-loan-terms-and-interest-booking.md): interest, booking dates,
 * the repayment projection, the planner and the comparison with investing the money.
 *
 * Everything is pure and works on integer minor units: no floating point touches an amount.
 * Rates are integers in millionths of a percent (3.45 % = 3_450_000), interest is counted 30/360
 * and rounded half up to the minor unit.
 */
import { addDays } from "./matching.ts";
import { addMonthsClamped } from "./recurrence.ts";

export type RatePeriod = "year" | "month";
export type BookingFrequency = "monthly" | "quarterly" | "yearly";
export type PaymentMode = "schedules" | "annuity" | "principal";

export const RATE_PERIODS = ["year", "month"] as const;
export const BOOKING_FREQUENCIES = ["monthly", "quarterly", "yearly"] as const;
export const PAYMENT_MODES = ["schedules", "annuity", "principal"] as const;

/** 1 % in the unit of a stored rate. */
export const RATE_PER_PERCENT = 1_000_000;
/** Divisor that turns a stored rate into a fraction: 3_450_000 / 1e8 = 0.0345. */
const RATE_DENOMINATOR = 100n * BigInt(RATE_PER_PERCENT);
/** Highest rate that is accepted: 100 % (per year or per month). */
export const MAX_RATE = 100 * RATE_PER_PERCENT;
/** The projection stops after this many years; a loan that runs longer "never ends". */
export const MAX_PROJECTION_YEARS = 50;
/** Debts beyond this (minor units) are not simulated further (the numbers would overflow). */
const DEBT_LIMIT = 100_000_000_000_000;

const monthsOf: Record<BookingFrequency, number> = { monthly: 1, quarterly: 3, yearly: 12 };

/** `a * b / c` for non-negative integers, rounded half up, exact (BigInt in between). */
export function mulDivRound(a: number, b: number, c: number): number {
  const numerator = BigInt(Math.abs(a)) * BigInt(Math.abs(b));
  const denominator = BigInt(c);
  const value = Number((2n * numerator + denominator) / (2n * denominator));
  return a < 0 !== b < 0 ? -value : value;
}

// --- Rates ---------------------------------------------------------------------------------

/** The nominal rate per year; a monthly rate counts twelve times (no compounding). */
export const annualRate = (rate: number, period: RatePeriod): number =>
  period === "month" ? rate * 12 : rate;

/**
 * Parses a percentage as a plain decimal string ("3.45") into a stored rate. At most six decimals.
 * Locale input goes through `parseLocaleNumber` first.
 */
export function parseRatePercent(decimal: string): number {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(decimal.trim());
  if (!match) throw new SyntaxError(`Invalid percentage: "${decimal}"`);
  const [, whole = "0", fraction = ""] = match;
  const rate = Number(whole) * RATE_PER_PERCENT + Number(fraction.padEnd(6, "0"));
  if (!Number.isSafeInteger(rate) || rate > MAX_RATE) {
    throw new RangeError(`Percentage out of range: "${decimal}"`);
  }
  return rate;
}

/** A stored rate as a decimal string without trailing zeros: `3450000` → "3.45", `5000000` → "5". */
export function formatRatePercent(rate: number, decimalSeparator = "."): string {
  const whole = Math.floor(rate / RATE_PER_PERCENT);
  const fraction = String(rate % RATE_PER_PERCENT)
    .padStart(6, "0")
    .replace(/0+$/, "");
  return fraction ? `${whole}${decimalSeparator}${fraction}` : String(whole);
}

// --- 30/360 interest -----------------------------------------------------------------------

const parts = (date: string) => {
  const [y = 0, m = 1, d = 1] = date.split("-").map(Number);
  return { y, m, d };
};
const pad = (n: number, width: number) => String(n).padStart(width, "0");
const daysInMonth = (year: number, month: number) =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();
/** The date in the month, with a day beyond the month's end clamped to its last day. */
export const dateIn = (year: number, month: number, day: number) =>
  `${pad(year, 4)}-${pad(month, 2)}-${pad(Math.min(day, daysInMonth(year, month)), 2)}`;

/**
 * Days from `a` to `b` in the 30E/360 convention: every month has 30 days (the 31st and the last
 * day of February count as the 30th), so a full month is exactly 30 days.
 */
export function days360(a: string, b: string): number {
  const day = ({ y, m, d }: { y: number; m: number; d: number }) =>
    m === 2 && d === daysInMonth(y, 2) ? 30 : Math.min(d, 30);
  const pa = parts(a);
  const pb = parts(b);
  return (pb.y - pa.y) * 360 + (pb.m - pa.m) * 30 + (day(pb) - day(pa));
}

/**
 * Interest on `debt` (minor units, ≥ 0) for `days` 30/360 days at `annualRatePerMillion`
 * (millionths of a percent per year), rounded half up to the minor unit.
 */
export function interestFor(debt: number, annualRatePerMillion: number, days: number): number {
  if (debt <= 0 || annualRatePerMillion <= 0 || days <= 0) return 0;
  const numerator = BigInt(debt) * BigInt(annualRatePerMillion) * BigInt(days);
  const denominator = RATE_DENOMINATOR * 360n;
  return Number((2n * numerator + denominator) / (2n * denominator));
}

// --- Booking dates -------------------------------------------------------------------------

/**
 * When interest is booked: monthly in every month, quarterly in January, April, July and October,
 * yearly in January, on `day` (clamped to the month's length). Every booking covers the period
 * since the previous one.
 */
export interface BookingSchedule {
  frequency: BookingFrequency;
  /** 1–31. */
  day: number;
}

const monthIndex = (date: string) => {
  const { y, m } = parts(date);
  return y * 12 + (m - 1);
};
const dateOfMonthIndex = (index: number, day: number) =>
  dateIn(Math.floor(index / 12), (index % 12) + 1, day);

/** Booking dates `d` with `after < d <= through`, in order. */
export function bookingDatesBetween(
  schedule: BookingSchedule,
  after: string,
  through: string,
): string[] {
  const step = monthsOf[schedule.frequency];
  const found: string[] = [];
  // Start one period early: the date of the first month in range may still lie before `after`.
  let index = monthIndex(after) - step;
  index -= ((index % step) + step) % step;
  for (; index <= monthIndex(through) + step && found.length < 100_000; index += step) {
    const date = dateOfMonthIndex(index, schedule.day);
    if (date > after && date <= through) found.push(date);
  }
  return found;
}

/** The latest booking date strictly before `date`. */
export function previousBookingDate(schedule: BookingSchedule, date: string): string {
  const step = monthsOf[schedule.frequency];
  let index = monthIndex(date);
  index -= ((index % step) + step) % step;
  for (;;) {
    const candidate = dateOfMonthIndex(index, schedule.day);
    if (candidate < date) return candidate;
    index -= step;
  }
}

/** The latest booking date on or before `date`. */
export const bookingDateOnOrBefore = (schedule: BookingSchedule, date: string): string =>
  previousBookingDate(schedule, addDays(date, 1));

export interface DueBooking {
  /** The booking date: the transaction's date. */
  date: string;
  /** Where the interest of this booking starts (the previous booking, or the accrual start). */
  periodStart: string;
  /** 30/360 days the interest covers: a regular period is exactly 30, 90 or 360. */
  days: number;
}

/**
 * The bookings due after `from` (the end of the last booked period, or where the interest starts
 * for the first time) up to and including `through`. A period between two regular booking dates
 * counts full months (months × 30 days); any other (the first one, pro rata from the day the
 * rate was stored, or after the schedule was changed) counts the days from its start.
 */
export function dueBookings(
  schedule: BookingSchedule,
  from: string,
  through: string,
): DueBooking[] {
  const regularDays = monthsOf[schedule.frequency] * 30;
  let periodStart = from;
  return bookingDatesBetween(schedule, from, through).map((date) => {
    const regular = previousBookingDate(schedule, date) === periodStart;
    const due = { date, periodStart, days: regular ? regularDays : days360(periodStart, date) };
    periodStart = date;
    return due;
  });
}

// --- Projection ----------------------------------------------------------------------------

/** What is paid every month: a fixed payment, or a fixed repayment plus the interest booked. */
export interface MonthlyPayment {
  /** `fixed`: this amount per month (schedules, annuity). `principal`: this much principal plus the interest booked since the last payment. */
  kind: "fixed" | "principal";
  /** Positive minor units. */
  amount: number;
  /** 1–31, clamped to short months. */
  day: number;
}

export interface SpecialRepayment {
  date: string;
  /** Positive minor units. */
  amount: number;
}

export interface ProjectionInput {
  today: string;
  /** The debt today in positive minor units (the account balance negated). */
  debt: number;
  /** Nominal rate per year, millionths of a percent. */
  annualRate: number;
  booking: BookingSchedule;
  /** Where the not yet booked interest starts: the end of the last booked period. */
  accruedFrom: string;
  payment: MonthlyPayment;
  specials?: readonly SpecialRepayment[];
}

/** Everything that happens on one date, in the order of real bookings: interest, then payments. */
export interface ProjectionStep {
  date: string;
  /** Interest booked on this date (0 if none). */
  interest: number;
  /** Paid on this date: the monthly payment and special repayments. */
  payment: number;
  /** The special repayment contained in `payment`. */
  special: number;
  /** The debt after this date. */
  debt: number;
}

export interface Projection {
  steps: ProjectionStep[];
  /** Special repayments dated today or earlier: applied before the first step. */
  upfront: number;
  /** The date the last payment clears the debt; null while the debt is still there at the end. */
  payoffDate: string | null;
  /** The payment doesn't cover the interest (or the loan runs longer than 50 years). */
  neverEnds: boolean;
  totalInterest: number;
  /** All payments including special repayments (and `upfront`). */
  totalPayments: number;
}

const monthKey = (date: string) => date.slice(0, 7);

const max = (a: string, b: string) => (a > b ? a : b);

/** Whole months from `a` to `b` (a day short of a month doesn't count). */
export function wholeMonthsBetween(a: string, b: string): number {
  const pa = parts(a);
  const pb = parts(b);
  return (pb.y - pa.y) * 12 + (pb.m - pa.m) - (pb.d < pa.d ? 1 : 0);
}

/**
 * Simulates the loan day by day (only days on which something happens need a step), until the
 * debt is paid or {@link MAX_PROJECTION_YEARS} are over. On a day the interest is booked first
 * (on the previous day's debt), then the monthly payment is made, then special repayments. The
 * last payment is reduced to what is left.
 */
export function projectLoan(input: ProjectionInput): Projection {
  const { today, annualRate: rate, booking, payment } = input;
  const horizon = addMonthsClamped(today, MAX_PROJECTION_YEARS * 12);
  let debt = Math.max(0, input.debt);
  let totalInterest = 0;
  let totalPayments = 0;

  // Special repayments that are already due happen before anything else.
  const specialsByDate = new Map<string, number>();
  let upfront = 0;
  for (const s of input.specials ?? []) {
    if (s.amount <= 0) continue;
    if (s.date <= today) {
      const paid = Math.min(s.amount, debt);
      upfront += paid;
      debt -= paid;
    } else {
      specialsByDate.set(s.date, (specialsByDate.get(s.date) ?? 0) + s.amount);
    }
  }
  totalPayments += upfront;

  const projection: Projection = {
    steps: [],
    upfront,
    payoffDate: null,
    neverEnds: false,
    totalInterest,
    totalPayments,
  };
  if (debt === 0) return { ...projection, payoffDate: input.debt > 0 ? today : null };

  // Interest not yet booked counts from the last booking, but never from before the latest
  // regular booking date: missed ones are the job's business (and may have been booked by the bank).
  let periodStart = max(input.accruedFrom, bookingDateOnOrBefore(booking, today));
  const bookingDates = new Set(bookingDatesBetween(booking, today, horizon));
  const paymentDates = new Set<string>();
  for (let i = 0; i <= MAX_PROJECTION_YEARS * 12 + 1; i++) {
    const paymentDate = dateOfMonthIndex(monthIndex(today) + i, payment.day);
    if (paymentDate > today && paymentDate <= horizon) paymentDates.add(paymentDate);
  }
  const dates = [...new Set([...bookingDates, ...paymentDates, ...specialsByDate.keys()])]
    .filter((d) => d <= horizon)
    .sort();

  let interestSincePayment = 0;
  for (const date of dates) {
    let interest = 0;
    if (bookingDates.has(date)) {
      const regular = previousBookingDate(booking, date) === periodStart;
      const days = regular ? monthsOf[booking.frequency] * 30 : days360(periodStart, date);
      interest = interestFor(debt, rate, days);
      periodStart = date;
      debt += interest;
      interestSincePayment += interest;
      totalInterest += interest;
    }
    let paid = 0;
    if (paymentDates.has(date)) {
      const due = payment.kind === "fixed" ? payment.amount : payment.amount + interestSincePayment;
      paid = Math.min(due, debt);
      if (payment.kind === "principal") interestSincePayment = 0;
      debt -= paid;
    }
    const special = Math.min(specialsByDate.get(date) ?? 0, debt);
    debt -= special;
    totalPayments += paid + special;
    projection.steps.push({ date, interest, payment: paid + special, special, debt });
    if (debt === 0) {
      return { ...projection, payoffDate: date, totalInterest, totalPayments };
    }
    if (debt > DEBT_LIMIT) break;
  }
  return { ...projection, neverEnds: true, totalInterest, totalPayments };
}

/** One row of the table / one group of bars: a month ("2026-11") or a year ("2026"). */
export interface PeriodRow {
  key: string;
  payment: number;
  interest: number;
  /** `payment − interest`: what the debt went down by (negative if the payment is too small). */
  principal: number;
  /** The debt at the end of the period. */
  debt: number;
}

export type Resolution = "month" | "year";

/** The steps summed per month or per year. */
export function aggregateProjection(
  steps: readonly ProjectionStep[],
  resolution: Resolution,
): PeriodRow[] {
  const rows = new Map<string, PeriodRow>();
  for (const step of steps) {
    const key = resolution === "month" ? monthKey(step.date) : step.date.slice(0, 4);
    const row = rows.get(key) ?? { key, payment: 0, interest: 0, principal: 0, debt: 0 };
    row.payment += step.payment;
    row.interest += step.interest;
    row.principal = row.payment - row.interest;
    row.debt = step.debt;
    rows.set(key, row);
  }
  return [...rows.values()];
}

// --- Planner -------------------------------------------------------------------------------

export interface Scenario {
  /** A one-off repayment. */
  special?: SpecialRepayment | undefined;
  /** The new monthly payment (fixed) or the new monthly principal, in the unit of the mode. */
  amount?: number | undefined;
}

/** The input of the same loan with the scenario applied. */
export function applyScenario(input: ProjectionInput, scenario: Scenario): ProjectionInput {
  return {
    ...input,
    payment:
      scenario.amount !== undefined && scenario.amount > 0
        ? { ...input.payment, amount: scenario.amount }
        : input.payment,
    specials: [...(input.specials ?? []), ...(scenario.special ? [scenario.special] : [])],
  };
}

export interface ScenarioComparison {
  /** Months earlier the loan is paid off (≥ 0), null if either plan never ends. */
  monthsSaved: number | null;
  interestSaved: number;
}

export function compareScenario(current: Projection, scenario: Projection): ScenarioComparison {
  const finite = current.payoffDate !== null && scenario.payoffDate !== null;
  return {
    monthsSaved:
      finite && current.payoffDate && scenario.payoffDate
        ? wholeMonthsBetween(scenario.payoffDate, current.payoffDate)
        : null,
    interestSaved: current.totalInterest - scenario.totalInterest,
  };
}

// --- Repaying vs. investing ----------------------------------------------------------------

export interface InvestmentInput {
  today: string;
  current: Projection;
  scenario: Projection;
  /** Return per year, millionths of a percent. */
  returnRate: number;
  /** Tax on the gain at the end, millionths of a percent (26.375 % = 26_375_000). */
  taxRate: number;
}

export interface InvestmentPoint {
  /** "YYYY-MM". */
  month: string;
  /** Value of the freed payments (option A, repay), after tax. */
  repay: number;
  /** Value of the invested extra money (option B, invest), after tax. */
  invest: number;
}

export interface InvestmentComparison {
  /** The date both options are compared at: the payoff of the current plan. */
  atDate: string;
  repay: { invested: number; value: number };
  invest: { invested: number; value: number };
  /** `repay − invest` after tax: positive = repaying is better. */
  difference: number;
  series: InvestmentPoint[];
}

const afterTax = (value: number, invested: number, taxRate: number) => {
  const gain = value - invested;
  return gain > 0 ? value - mulDivRound(gain, taxRate, 100 * RATE_PER_PERCENT) : value;
};

/**
 * Compares the scenario (repay earlier or more) with investing the money instead, at the date the
 * current plan would have ended. Every date both plans pay a different amount, the plan that pays
 * less has that difference left over: option A (repay) invests what it no longer has to pay once
 * its loan is gone, option B (invest) invests the extra money it didn't repay. Returns are
 * compounded monthly (a contribution of a month starts earning in the next); the tax on the gain
 * is deducted at the end. Null if the current plan never ends or the scenario doesn't.
 */
export function compareWithInvesting(input: InvestmentInput): InvestmentComparison | null {
  const { today, current, scenario, returnRate, taxRate } = input;
  const end = current.payoffDate;
  if (!end || !scenario.payoffDate || end <= today) return null;

  // What each plan pays per date up to the end (the scenario's upfront repayment: today).
  const paid = new Map<string, { current: number; scenario: number }>();
  const at = (date: string) => {
    const entry = paid.get(date) ?? { current: 0, scenario: 0 };
    paid.set(date, entry);
    return entry;
  };
  at(today).scenario += scenario.upfront;
  at(today).current += current.upfront;
  for (const step of current.steps) if (step.date <= end) at(step.date).current += step.payment;
  for (const step of scenario.steps) if (step.date <= end) at(step.date).scenario += step.payment;

  const first = monthIndex(today);
  const last = monthIndex(end);
  const repayIn = new Array<number>(last - first + 1).fill(0);
  const investIn = new Array<number>(last - first + 1).fill(0);
  for (const [date, { current: c, scenario: s }] of paid) {
    const slot = monthIndex(date) - first;
    if (s > c) investIn[slot] = (investIn[slot] ?? 0) + (s - c);
    else if (c > s) repayIn[slot] = (repayIn[slot] ?? 0) + (c - s);
  }

  const monthlyDivisor = 100 * RATE_PER_PERCENT * 12;
  let repay = 0;
  let invest = 0;
  let repayInvested = 0;
  let investInvested = 0;
  const series: InvestmentPoint[] = [];
  for (let slot = 0; slot < repayIn.length; slot++) {
    repay += mulDivRound(repay, returnRate, monthlyDivisor);
    invest += mulDivRound(invest, returnRate, monthlyDivisor);
    repay += repayIn[slot] ?? 0;
    invest += investIn[slot] ?? 0;
    repayInvested += repayIn[slot] ?? 0;
    investInvested += investIn[slot] ?? 0;
    const index = first + slot;
    series.push({
      month: `${pad(Math.floor(index / 12), 4)}-${pad((index % 12) + 1, 2)}`,
      repay: afterTax(repay, repayInvested, taxRate),
      invest: afterTax(invest, investInvested, taxRate),
    });
  }
  const lastPoint = series[series.length - 1] ?? { repay: 0, invest: 0 };
  return {
    atDate: end,
    repay: { invested: repayInvested, value: lastPoint.repay },
    invest: { invested: investInvested, value: lastPoint.invest },
    difference: lastPoint.repay - lastPoint.invest,
    series,
  };
}
