/**
 * Investment and savings accounts (docs/adr/0031-investment-return-model.md): returns at an
 * effective annual rate, the historical (money-weighted) return, the projection of contributions
 * and gain towards a plan target and the simulator.
 *
 * Amounts are integer minor units and are rounded half up. A rate is an integer in millionths of
 * a percent (5 % = 5_000_000), effective per year. Only the *period factor* `(1 + r)^share − 1`
 * needs a fractional power; it is computed once per period in double precision and scaled to an
 * integer (1e-15), the amount is then multiplied in exact BigInt arithmetic, so no float touches
 * an amount. Periods count 30/360 days like loans (a full month is 1/12 of a year).
 */

import { type PriceModel, priceRatio, scaleByRatio } from "./inflation.ts";
import {
  type BookingFrequency,
  type BookingSchedule,
  bookingDateOnOrBefore,
  bookingDatesBetween,
  dateIn,
  days360,
  previousBookingDate,
  RATE_PER_PERCENT,
  type Resolution,
} from "./loan.ts";
import { addMonthsClamped } from "./recurrence.ts";

export const INVESTMENT_ACCOUNT_TYPES = ["investment", "savings"] as const;
export const SAVINGS_MODES = ["schedules", "fixed"] as const;
export const TARGET_KINDS = ["default", "amount", "date"] as const;
export type SavingsMode = (typeof SAVINGS_MODES)[number];
export type TargetKind = (typeof TARGET_KINDS)[number];

/** The default projection horizon, a rolling window from today. */
export const DEFAULT_HORIZON_YEARS = 5;
/** A target amount that is not reached by then counts as "never". */
export const MAX_INVESTMENT_YEARS = 50;
/** The historical return is only shown with at least this much history. */
export const MIN_HISTORY_MONTHS = 12;
/** Values beyond this (minor units) are not simulated further. */
const VALUE_LIMIT = 100_000_000_000_000;

const FACTOR_SCALE = 1_000_000_000_000_000n;
const RATE_DENOMINATOR = 100 * RATE_PER_PERCENT;

const monthsOf: Record<BookingFrequency, number> = { monthly: 1, quarterly: 3, yearly: 12 };

const parts = (date: string) => {
  const [y = 0, m = 1, d = 1] = date.split("-").map(Number);
  return { y, m, d };
};
const monthIndex = (date: string) => {
  const { y, m } = parts(date);
  return y * 12 + (m - 1);
};
const dateOfMonthIndex = (index: number, day: number) =>
  dateIn(Math.floor(index / 12), (index % 12) + 1, day);

// --- Return per period ---------------------------------------------------------------------

/**
 * `(1 + rate)^(days / 360) − 1` scaled by 1e15 and rounded, for an effective yearly `rate`
 * (millionths of a percent, above −100 %).
 */
export function periodFactor(rate: number, days: number): bigint {
  if (days <= 0 || rate <= -100 * RATE_PER_PERCENT) return 0n;
  const factor = (1 + rate / RATE_DENOMINATOR) ** (days / 360) - 1;
  return BigInt(Math.round(factor * 1e15));
}

/** The return on `balance` for `days` 30/360 days at the effective yearly `rate`, half up. */
export function returnFor(balance: number, rate: number, days: number): number {
  if (balance <= 0 || days <= 0) return 0;
  const numerator = BigInt(balance) * periodFactor(rate, days);
  const negative = numerator < 0n;
  const magnitude = negative ? -numerator : numerator;
  const value = Number((2n * magnitude + FACTOR_SCALE) / (2n * FACTOR_SCALE));
  return negative ? -value : value;
}

// --- Historical return (XIRR) --------------------------------------------------------------

export interface CashFlow {
  date: string;
  /** Positive = money paid into the account, negative = paid out. */
  amount: number;
}

const dayNumber = (date: string) => {
  const { y, m, d } = parts(date);
  return Date.UTC(y, m - 1, d) / 86_400_000;
};

/** Whole months from `a` to `b` (a day short of a month doesn't count). */
const monthsBetween = (a: string, b: string) => {
  const pa = parts(a);
  const pb = parts(b);
  return (pb.y - pa.y) * 12 + (pb.m - pa.m) - (pb.d < pa.d ? 1 : 0);
};

/**
 * The money-weighted return (XIRR) as an effective rate per year: the rate at which all cash flows
 * grow to `finalValue` on `today`. Null with less than {@link MIN_HISTORY_MONTHS} months of
 * history, without a contribution, or if no rate between −99 % and 1000 % fits. Rounded to the
 * stored unit (millionths of a percent).
 */
export function historicalReturn(
  flows: readonly CashFlow[],
  finalValue: number,
  today: string,
): number | null {
  const dated = flows.filter((f) => f.amount !== 0 && f.date <= today);
  if (dated.length === 0) return null;
  const first = dated.map((f) => f.date).sort()[0] ?? today;
  if (monthsBetween(first, today) < MIN_HISTORY_MONTHS) return null;
  if (!dated.some((f) => f.amount > 0)) return null;
  const years = dated.map((f) => ({
    amount: f.amount,
    y: (dayNumber(today) - dayNumber(f.date)) / 365,
  }));
  // What the flows would be worth today at rate r, minus what the account is worth.
  const surplus = (r: number) =>
    years.reduce((sum, f) => sum + f.amount * (1 + r) ** f.y, 0) - finalValue;
  let low = -0.99;
  let high = 10;
  let fLow = surplus(low);
  const fHigh = surplus(high);
  if (!Number.isFinite(fLow) || !Number.isFinite(fHigh) || fLow * fHigh > 0) return null;
  for (let i = 0; i < 200; i++) {
    const mid = (low + high) / 2;
    const f = surplus(mid);
    if (f === 0) {
      low = high = mid;
      break;
    }
    if (f * fLow > 0) {
      low = mid;
      fLow = f;
    } else {
      high = mid;
    }
  }
  return Math.round(((low + high) / 2) * RATE_DENOMINATOR);
}

/**
 * The money-weighted return above inflation: every contribution and withdrawal in today's
 * purchasing power (ADR 0102). Null like {@link historicalReturn}.
 */
export function realReturn(
  flows: readonly CashFlow[],
  finalValue: number,
  today: string,
  prices: PriceModel,
): number | null {
  return historicalReturn(
    flows.map((f) => ({
      date: f.date,
      amount: scaleByRatio(f.amount, priceRatio(prices, f.date, today)),
    })),
    finalValue,
    today,
  );
}

/** The inflation that fits a nominal and a real return: `(1 + nominal) / (1 + real) − 1`. */
export const impliedInflation = (nominal: number, real: number): number =>
  Math.round(((RATE_DENOMINATOR + nominal) / (RATE_DENOMINATOR + real) - 1) * RATE_DENOMINATOR);

// --- Projection ----------------------------------------------------------------------------

export type PlanTarget =
  | { kind: "default" }
  /**
   * With `priceBasis` the amount is meant in the purchasing power of that day and grows with
   * inflation from there.
   */
  | { kind: "amount"; amount: number; priceBasis?: string | undefined }
  | { kind: "date"; date: string };

/** The amount of an "amount" target in the money of `date`. */
export function targetAmountOn(
  target: { amount: number; priceBasis?: string | undefined },
  date: string,
  inflation: PriceModel | undefined,
): number {
  if (!target.priceBasis || !inflation) return target.amount;
  return scaleByRatio(target.amount, priceRatio(inflation, target.priceBasis, date));
}

export interface Savings {
  /** Minor units per month, ≥ 0. */
  amount: number;
  /** 1–31, clamped to short months. */
  day: number;
  /** The yearly increase of the amount ("Dynamik"), none if absent. */
  growth?: SavingsGrowth | undefined;
}

export interface SavingsGrowth {
  /** Millionths of a percent per year: 3 % = 3_000_000. */
  rate: number;
  /** 1–12, the month from whose savings date on the raised amount is saved. */
  month: number;
}

/** `amount` raised `times` times by `rate`, rounded half up after each raise. */
export function grownAmount(amount: number, rate: number, times: number): number {
  if (rate <= 0 || amount <= 0) return amount;
  const denominator = BigInt(RATE_DENOMINATOR);
  const factor = denominator + BigInt(rate);
  let value = BigInt(amount);
  for (let i = 0; i < times && value <= BigInt(VALUE_LIMIT); i++) {
    value = (2n * value * factor + denominator) / (2n * denominator);
  }
  return Number(value);
}

/**
 * How often the savings are raised between the month of `from` (in which `from`'s amount is the
 * current one) and the month of `date`: once for every `month` after `from`'s month.
 */
export function raisesBetween(from: string, date: string, month: number): number {
  const yearOf = (d: string) => Math.floor((monthIndex(d) - (month - 1)) / 12);
  return Math.max(0, yearOf(date) - yearOf(from));
}

export interface OneOff {
  date: string;
  /** Positive = payment, negative = withdrawal. */
  amount: number;
}

export interface InvestmentProjectionInput {
  today: string;
  /** The balance today, everything dated up to today. */
  balance: number;
  /** The sum of contributions up to today (the rest of the balance is gain). */
  contributed: number;
  /** Effective rate per year, millionths of a percent. Null: no rate known, no return. */
  rate: number | null;
  booking: BookingSchedule;
  /** Where the not yet booked return starts: the end of the last booked period. */
  accruedFrom: string;
  savings: Savings;
  /** From this date the monthly savings are `amount` instead (simulator). */
  savingsChange?: { from: string; amount: number } | undefined;
  oneOffs?: readonly OneOff[];
  target: PlanTarget;
  /** How prices develop; only a target in purchasing power depends on it. */
  inflation?: PriceModel | undefined;
}

export interface InvestmentStep {
  date: string;
  /** Paid in (negative: paid out) on this date. */
  contribution: number;
  /** The return booked on this date. */
  gain: number;
  /** The value after this date. */
  value: number;
}

export interface InvestmentProjection {
  steps: InvestmentStep[];
  /** The last day simulated: the end date, or the day the amount was reached. */
  endDate: string;
  endValue: number;
  /** Contributions and gain accumulated since today. */
  addedContribution: number;
  addedGain: number;
  /** "amount" target: the date it is reached (null: not within the horizon). */
  reachedDate: string | null;
  /** The target kind actually projected. */
  target: PlanTarget;
}

export const projectionHorizon = (today: string, target: PlanTarget): string => {
  if (target.kind === "date" && target.date > today) return target.date;
  if (target.kind === "amount") return addMonthsClamped(today, MAX_INVESTMENT_YEARS * 12);
  return addMonthsClamped(today, DEFAULT_HORIZON_YEARS * 12);
};

/** The plan target that is still ahead: a reached amount or a passed date falls back to the default. */
export function activeTarget(
  target: PlanTarget,
  today: string,
  balance: number,
  inflation?: PriceModel,
): PlanTarget {
  if (target.kind === "amount" && balance >= targetAmountOn(target, today, inflation)) {
    return { kind: "default" };
  }
  if (target.kind === "date" && target.date <= today) return { kind: "default" };
  return target;
}

/**
 * Simulates the account day by day (only days on which something happens need a step): on a
 * booking date the return on the previous day's balance first, then the monthly savings, then
 * one-off payments. Ends at the horizon, or on the day an "amount" target is reached.
 */
export function projectInvestment(input: InvestmentProjectionInput): InvestmentProjection {
  const { today, booking, savings } = input;
  const target = activeTarget(input.target, today, input.balance, input.inflation);
  const horizon = projectionHorizon(today, target);
  const rate = input.rate;
  let value = Math.max(0, input.balance);

  const oneOffs = new Map<string, number>();
  for (const o of input.oneOffs ?? []) {
    if (o.date > today && o.date <= horizon && o.amount !== 0) {
      oneOffs.set(o.date, (oneOffs.get(o.date) ?? 0) + o.amount);
    }
  }
  const bookingDates = new Set(bookingDatesBetween(booking, today, horizon));
  const savingsDates = new Set<string>();
  for (let i = 0; i <= MAX_INVESTMENT_YEARS * 12 + 1; i++) {
    const date = dateOfMonthIndex(monthIndex(today) + i, savings.day);
    if (date > today && date <= horizon) savingsDates.add(date);
  }
  const dates = [...new Set([...bookingDates, ...savingsDates, ...oneOffs.keys()])].sort();
  if (target.kind !== "amount") dates.push(...(dates.at(-1) === horizon ? [] : [horizon]));

  // Never from before the latest regular booking date: missed ones are the job's business.
  let periodStart =
    [input.accruedFrom, bookingDateOnOrBefore(booking, today)].sort().at(-1) ?? today;
  const steps: InvestmentStep[] = [];
  let addedContribution = 0;
  let addedGain = 0;
  let reachedDate: string | null = null;

  for (const date of dates) {
    let gain = 0;
    let contribution = 0;
    if (bookingDates.has(date)) {
      const regular = previousBookingDate(booking, date) === periodStart;
      const days = regular ? monthsOf[booking.frequency] * 30 : days360(periodStart, date);
      gain = rate === null ? 0 : returnFor(value, rate, days);
      periodStart = date;
    }
    value += gain;
    if (savingsDates.has(date)) {
      // A new amount is current in the month it starts; raises count from there.
      const change = input.savingsChange && date >= input.savingsChange.from;
      const base = change ? (input.savingsChange?.amount ?? 0) : savings.amount;
      const since = change ? (input.savingsChange?.from ?? today) : today;
      const growth = savings.growth;
      contribution += growth
        ? grownAmount(base, growth.rate, raisesBetween(since, date, growth.month))
        : base;
    }
    contribution += oneOffs.get(date) ?? 0;
    // A withdrawal can't take more than there is.
    contribution = Math.max(contribution, -value);
    value += contribution;
    addedContribution += contribution;
    addedGain += gain;
    steps.push({ date, contribution, gain, value });
    if (target.kind === "amount" && value >= targetAmountOn(target, date, input.inflation)) {
      reachedDate = date;
      break;
    }
    if (value > VALUE_LIMIT) break;
  }
  const last = steps.at(-1);
  return {
    steps,
    endDate: last?.date ?? today,
    endValue: last?.value ?? value,
    addedContribution,
    addedGain,
    reachedDate,
    target,
  };
}

// --- Aggregation ---------------------------------------------------------------------------

/** One row of the table / one point of the chart: a month ("2026-11") or a year ("2026"). */
export interface InvestmentRow {
  key: string;
  contribution: number;
  gain: number;
  /** The value at the end of the period. */
  value: number;
  /** Contributions and gain accumulated since the account started, at the end of the period. */
  cumContribution: number;
  cumGain: number;
}

/** The steps summed per month or year, on top of the contributions and gain of today. */
export function aggregateInvestment(
  steps: readonly InvestmentStep[],
  resolution: Resolution,
  baseline: { contributed: number; balance: number },
): InvestmentRow[] {
  const rows = new Map<string, InvestmentRow>();
  let cumContribution = baseline.contributed;
  let cumGain = baseline.balance - baseline.contributed;
  for (const step of steps) {
    const key = resolution === "month" ? step.date.slice(0, 7) : step.date.slice(0, 4);
    const row = rows.get(key) ?? {
      key,
      contribution: 0,
      gain: 0,
      value: 0,
      cumContribution: 0,
      cumGain: 0,
    };
    cumContribution += step.contribution;
    cumGain += step.gain;
    row.contribution += step.contribution;
    row.gain += step.gain;
    row.value = step.value;
    row.cumContribution = cumContribution;
    row.cumGain = cumGain;
    rows.set(key, row);
  }
  return [...rows.values()];
}

// --- Simulator -----------------------------------------------------------------------------

export interface InvestmentScenario {
  /** The new monthly savings, from `from` on. */
  savings?: { amount: number; from: string } | undefined;
  /** A one-off payment (negative: withdrawal). */
  oneOff?: OneOff | undefined;
  /** A different effective return from today. */
  rate?: number | undefined;
  /** A different yearly increase of the savings (millionths of a percent, 0 = none). */
  growth?: number | undefined;
}

export function applyInvestmentScenario(
  input: InvestmentProjectionInput,
  scenario: InvestmentScenario,
): InvestmentProjectionInput {
  return {
    ...input,
    savings:
      scenario.growth === undefined
        ? input.savings
        : {
            ...input.savings,
            growth: { rate: scenario.growth, month: input.savings.growth?.month ?? 1 },
          },
    rate: scenario.rate ?? input.rate,
    savingsChange: scenario.savings ?? input.savingsChange,
    oneOffs: [...(input.oneOffs ?? []), ...(scenario.oneOff ? [scenario.oneOff] : [])],
  };
}

export interface ScenarioDifference {
  /** Scenario minus plan, at the end of the plan's horizon (end date target or default). */
  value: number;
  gain: number;
  /** "amount" target: months earlier (+) or later (−) the target is reached, null if either never does. */
  monthsEarlier: number | null;
}

/** The value of a projection on `date` (its last step on or before it, else the starting balance). */
export function valueOn(projection: InvestmentProjection, date: string, start: number): number {
  let value = start;
  for (const step of projection.steps) {
    if (step.date > date) break;
    value = step.value;
  }
  return value;
}

export function compareInvestmentScenario(
  plan: InvestmentProjection,
  scenario: InvestmentProjection,
  start: number,
): ScenarioDifference {
  if (plan.target.kind === "amount") {
    const both = plan.reachedDate !== null && scenario.reachedDate !== null;
    return {
      value: scenario.endValue - plan.endValue,
      gain: scenario.addedGain - plan.addedGain,
      monthsEarlier:
        both && plan.reachedDate && scenario.reachedDate
          ? monthsBetweenSigned(scenario.reachedDate, plan.reachedDate)
          : null,
    };
  }
  return {
    value: valueOn(scenario, plan.endDate, start) - plan.endValue,
    gain: scenario.addedGain - plan.addedGain,
    monthsEarlier: null,
  };
}

const monthsBetweenSigned = (a: string, b: string) =>
  b >= a ? monthsBetween(a, b) : -monthsBetween(b, a);
