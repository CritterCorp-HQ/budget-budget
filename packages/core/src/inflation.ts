/**
 * Inflation and purchasing power for investment accounts (docs/domain/investments.md#inflation).
 * A rate is an integer in millionths of a percent, effective per year, like the returns. Only the
 * *price ratio* between two days needs a fractional power; amounts are converted with it in exact
 * BigInt arithmetic and rounded half up, so no float touches an amount.
 *
 * With index values (ADR 0102) a monthly value stands for the 15th of its month, in between the
 * index is interpolated geometrically by day, and outside of them it moves at the expected rate.
 */
import type { InvestmentProjection } from "./investment.ts";
import { RATE_PER_PERCENT } from "./loan.ts";

/** The ECB's target, the expected inflation of a budget that has not chosen another. */
export const DEFAULT_EXPECTED_INFLATION = 2 * RATE_PER_PERCENT;

/** World, the euro area (HICP) and the continents, offered before the countries. */
export const INFLATION_AGGREGATES = [
  "G001",
  "G163",
  "U002",
  "U019",
  "U142",
  "U150",
  "U009",
] as const;
export const DEFAULT_INFLATION_REGION = "DEU";
/** A series that ends longer ago than this many months gives no historical comparison. */
export const MAX_INFLATION_LAG_MONTHS = 12;
/** More missing months in a row than this and the usable series starts behind them. */
export const MAX_INDEX_GAP_MONTHS = 12;
/** Averages offered next to the expected inflation: the last 12 months and the last 10 years. */
export const AVERAGE_PERIODS = [12, 120] as const;

/** One value of a price index; `month` is "2026-10" (quarters: their middle month). */
export interface IndexValue {
  month: string;
  value: number;
}

/** How prices develop: the index where there is one, else the expected rate per year. */
export interface PriceModel {
  rate: number;
  /** Ascending, without long gaps (see {@link usableIndex}). */
  index?: readonly IndexValue[] | undefined;
}

const monthNumber = (month: string) =>
  Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;

/** Whole months from `a` to `b` ("2026-10"), negative if `b` is earlier. */
export const monthDistance = (a: string, b: string) => monthNumber(b) - monthNumber(a);

/** The values after the last gap longer than {@link MAX_INDEX_GAP_MONTHS}. */
export function usableIndex(values: readonly IndexValue[]): IndexValue[] {
  const sorted = [...values].sort((a, b) => a.month.localeCompare(b.month));
  let start = 0;
  for (let i = 1; i < sorted.length; i++) {
    const missing = monthDistance(sorted[i - 1]?.month ?? "", sorted[i]?.month ?? "") - 1;
    if (missing > MAX_INDEX_GAP_MONTHS) start = i;
  }
  return sorted.slice(start);
}

export const indexOutdated = (latestMonth: string, today: string) =>
  monthDistance(latestMonth, today.slice(0, 7)) > MAX_INFLATION_LAG_MONTHS;

const RATIO_SCALE = 1_000_000_000_000_000n;

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

const grown = (rate: number, days: number) => (1 + rate / (100 * RATE_PER_PERCENT)) ** (days / 365);

const valueDay = (v: IndexValue) => dayNumber(`${v.month}-15`);

/** The interpolated index on a day; `index` must not be empty. */
function levelOn(index: readonly IndexValue[], rate: number, day: number): number {
  const first = index[0] as IndexValue;
  const last = index[index.length - 1] as IndexValue;
  if (day <= valueDay(first)) return first.value * grown(rate, day - valueDay(first));
  if (day >= valueDay(last)) return last.value * grown(rate, day - valueDay(last));
  let low = 0;
  let high = index.length - 1;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (valueDay(index[mid] as IndexValue) <= day) low = mid;
    else high = mid;
  }
  const a = index[low] as IndexValue;
  const b = index[high] as IndexValue;
  return a.value * (b.value / a.value) ** ((day - valueDay(a)) / (valueDay(b) - valueDay(a)));
}

/** The price level on `to` relative to the one on `from` (1 = unchanged, `to` may be earlier). */
export function priceRatio(model: PriceModel, from: string, to: string): number {
  if (!model.index?.length) return grown(model.rate, dayNumber(to) - dayNumber(from));
  return (
    levelOn(model.index, model.rate, dayNumber(to)) /
    levelOn(model.index, model.rate, dayNumber(from))
  );
}

/**
 * The average inflation per year over the last `months` months of the index, rounded to a tenth of
 * a percentage point, or null if the index does not reach back that far.
 */
export function averageInflation(index: readonly IndexValue[], months: number): number | null {
  const first = index[0];
  const last = index[index.length - 1];
  if (!first || !last || monthDistance(first.month, last.month) < months) return null;
  const from = monthNumber(last.month) - months;
  const month = `${Math.floor(from / 12)}-${String((from % 12) + 1).padStart(2, "0")}`;
  const ratio = last.value / levelOn(index, 0, dayNumber(`${month}-15`));
  const rate = ratio ** (12 / months) - 1;
  return Math.round(rate * 1000) * (RATE_PER_PERCENT / 10);
}

/** `amount` × `ratio`, rounded half up (away from zero). */
export function scaleByRatio(amount: number, ratio: number): number {
  const numerator = BigInt(amount) * BigInt(Math.round(ratio * 1e15));
  const magnitude = numerator < 0n ? -numerator : numerator;
  const value = Number((2n * magnitude + RATIO_SCALE) / (2n * RATIO_SCALE));
  return numerator < 0n ? -value : value;
}

export interface RealProjection {
  projection: InvestmentProjection;
  /** The contributions up to today, each in today's purchasing power. */
  contributed: number;
}

/**
 * A projection in today's purchasing power. Every contribution is converted from its own date, the
 * value from the date it is reached, and the gain is what is left: it only shows what exceeds
 * inflation and can be negative. When the target is reached does not change.
 */
export function realProjection(
  projection: InvestmentProjection,
  {
    today,
    balance,
    contributions,
  }: {
    today: string;
    balance: number;
    /** Everything paid in (positive) or out (negative) up to today, by date. */
    contributions: readonly { date: string; amount: number }[];
  },
  model: PriceModel,
): RealProjection {
  const contributed = contributions.reduce(
    (sum, flow) => sum + scaleByRatio(flow.amount, priceRatio(model, flow.date, today)),
    0,
  );
  let previous = balance;
  let addedContribution = 0;
  const steps = projection.steps.map((step) => {
    const toToday = priceRatio(model, step.date, today);
    const value = scaleByRatio(step.value, toToday);
    const contribution = scaleByRatio(step.contribution, toToday);
    const gain = value - previous - contribution;
    previous = value;
    addedContribution += contribution;
    return { date: step.date, contribution, gain, value };
  });
  const endValue =
    steps.at(-1)?.value ??
    scaleByRatio(projection.endValue, priceRatio(model, projection.endDate, today));
  return {
    contributed,
    projection: {
      ...projection,
      steps,
      endValue,
      addedContribution,
      addedGain: endValue - balance - addedContribution,
    },
  };
}
