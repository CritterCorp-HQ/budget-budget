/**
 * Volatility of investment accounts and the range it gives the projection (ADR 0103). A
 * volatility is the standard deviation of the yearly log return, an integer in millionths of a
 * percent like a rate. Both are statistical estimates: they are computed in floating point and
 * rounded to the stored unit or the minor unit at the end.
 */

import { type PriceModel, priceRatio, scaleByRatio } from "./inflation.ts";
import {
  activeTarget,
  type InvestmentProjectionInput,
  projectInvestment,
  targetAmountOn,
} from "./investment.ts";
import { days360, RATE_PER_PERCENT, type Resolution } from "./loan.ts";
import { addMonthsClamped } from "./recurrence.ts";

/** Fewer returns between two values than this give no volatility. */
export const MIN_VOLATILITY_PERIODS = 12;
/** Values closer together than this are one. */
const MIN_PERIOD_DAYS = 7;
const MIN_HISTORY_DAYS = 365;
const RATE_DENOMINATOR = 100 * RATE_PER_PERCENT;

/** What happened on one day, ascending by date. */
export interface AccountDay {
  date: string;
  /** The change of the balance. */
  total: number;
  /** The part of it paid in or out (transfers, starting balance). */
  contributed: number;
  /** The value was updated: a gain or loss that is not an automatic return booking. */
  valuation: boolean;
}

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/**
 * The volatility per year from the value history: between two days on which the value was updated
 * the return is the gain on the value before it, plus the payments for the time they were in
 * (modified Dietz). Periods of different length are weighted by their length. Null with fewer
 * than {@link MIN_VOLATILITY_PERIODS} periods or less than a year.
 */
export function historicalVolatility(days: readonly AccountDay[]): number | null {
  const first = days[0];
  if (!first) return null;
  const periods: { years: number; log: number }[] = [];
  let start = { date: first.date, value: first.total };
  let value = first.total;
  let flows: { date: string; amount: number }[] = [];
  for (const day of days.slice(1)) {
    value += day.total;
    if (day.contributed !== 0) flows.push({ date: day.date, amount: day.contributed });
    const length = dayNumber(day.date) - dayNumber(start.date);
    if (!day.valuation || length < MIN_PERIOD_DAYS) continue;
    let paid = 0;
    let weighted = 0;
    for (const flow of flows) {
      paid += flow.amount;
      weighted += flow.amount * ((dayNumber(day.date) - dayNumber(flow.date)) / length);
    }
    const base = start.value + weighted;
    const gain = value - start.value - paid;
    if (base > 0 && gain / base > -1) {
      periods.push({ years: length / 365, log: Math.log1p(gain / base) });
    }
    start = { date: day.date, value };
    flows = [];
  }
  // In whole days: summed fractions of years fall a hair short of one.
  const spanDays = Math.round(periods.reduce((sum, p) => sum + p.years * 365, 0));
  if (periods.length < MIN_VOLATILITY_PERIODS || spanDays < MIN_HISTORY_DAYS) return null;
  const span = spanDays / 365;
  const drift = periods.reduce((sum, p) => sum + p.log, 0) / span;
  const variance =
    periods.reduce((sum, p) => sum + (p.log - drift * p.years) ** 2 / p.years, 0) /
    (periods.length - 1);
  return Math.min(Math.round(Math.sqrt(variance) * RATE_DENOMINATOR), RATE_DENOMINATOR);
}

/** A small seeded generator (mulberry32), uniform in [0, 1): the same range on every render. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The percentiles shown: pessimistic, median, optimistic. */
export const RANGE_PERCENTILES = { low: 10, median: 50, high: 90 } as const;

export interface RangeStep {
  date: string;
  low: number;
  median: number;
  high: number;
}

export interface InvestmentRange {
  steps: RangeStep[];
  /**
   * "amount" target: when it is reached, optimistic, median and pessimistic; null where that
   * share of the paths does not get there. Null for other targets.
   */
  reached: { early: string | null; median: string | null; late: string | null } | null;
}

/**
 * Monte Carlo over the projection: the same savings and payments on the same days, with a
 * lognormal return whose median is the expected return.
 */
export function investmentRange(
  input: InvestmentProjectionInput,
  volatility: number,
  { paths = 1000, random = seededRandom(1) }: { paths?: number; random?: () => number } = {},
): InvestmentRange {
  const target = activeTarget(input.target, input.today, input.balance, input.inflation);
  // For an amount the unlucky paths need longer than the plan: run the whole horizon.
  const schedule = projectInvestment(
    target.kind === "amount"
      ? { ...input, target: { kind: "date", date: addMonthsClamped(input.today, 600) } }
      : input,
  ).steps;
  const drift = Math.log1p((input.rate ?? 0) / RATE_DENOMINATOR);
  const sigma = volatility / RATE_DENOMINATOR;
  let spare: number | undefined;
  /** Standard normal (Box–Muller). */
  const normal = () => {
    if (spare !== undefined) {
      const value = spare;
      spare = undefined;
      return value;
    }
    const radius = Math.sqrt(-2 * Math.log(1 - random()));
    const angle = 2 * Math.PI * random();
    spare = radius * Math.sin(angle);
    return radius * Math.cos(angle);
  };

  const lengths = schedule.map(
    (step, i) => days360(schedule[i - 1]?.date ?? input.today, step.date) / 360,
  );
  const goals =
    target.kind === "amount"
      ? schedule.map((step) => targetAmountOn(target, step.date, input.inflation))
      : null;
  const values = schedule.map(() => new Float64Array(paths));
  /** The step each path reaches the amount at; `schedule.length` if never. */
  const reachedAt = new Float64Array(paths).fill(schedule.length);
  for (let path = 0; path < paths; path++) {
    let value = Math.max(0, input.balance);
    for (let i = 0; i < schedule.length; i++) {
      const years = lengths[i] ?? 0;
      value *= Math.exp(drift * years + sigma * Math.sqrt(years) * normal());
      value = Math.max(0, value + (schedule[i]?.contribution ?? 0));
      (values[i] as Float64Array)[path] = value;
      if (goals && reachedAt[path] === schedule.length && value >= (goals[i] ?? 0)) {
        reachedAt[path] = i;
      }
    }
  }

  const index = (percent: number) => Math.min(paths - 1, Math.floor((percent / 100) * paths));
  const steps = schedule.map((step, i) => {
    const sorted = (values[i] as Float64Array).sort();
    const at = (percent: number) => Math.round(sorted[index(percent)] ?? 0);
    return {
      date: step.date,
      low: at(RANGE_PERCENTILES.low),
      median: at(RANGE_PERCENTILES.median),
      high: at(RANGE_PERCENTILES.high),
    };
  });
  if (!goals) return { steps, reached: null };
  reachedAt.sort();
  const reachedDate = (percent: number) => schedule[reachedAt[index(percent)] ?? -1]?.date ?? null;
  return {
    steps,
    reached: {
      // Optimistic paths get there first.
      early: reachedDate(100 - RANGE_PERCENTILES.high),
      median: reachedDate(RANGE_PERCENTILES.median),
      late: reachedDate(100 - RANGE_PERCENTILES.low),
    },
  };
}

/** The range on `date`: its last step on or before it. */
export const rangeOn = (range: InvestmentRange, date: string): RangeStep | undefined =>
  range.steps.findLast((step) => step.date <= date);

/** A range in today's purchasing power; the dates an amount is reached stay as they are. */
export function realRange(
  range: InvestmentRange,
  today: string,
  prices: PriceModel,
): InvestmentRange {
  return {
    ...range,
    steps: range.steps.map((step) => {
      const toToday = priceRatio(prices, step.date, today);
      return {
        date: step.date,
        low: scaleByRatio(step.low, toToday),
        median: scaleByRatio(step.median, toToday),
        high: scaleByRatio(step.high, toToday),
      };
    }),
  };
}

/** The range at the end of each month or year, by row key ("2026-11" or "2026"). */
export function aggregateRange(
  range: InvestmentRange,
  resolution: Resolution,
): Map<string, RangeStep> {
  const length = resolution === "month" ? 7 : 4;
  return new Map(range.steps.map((step) => [step.date.slice(0, length), step]));
}
