/**
 * Inflation and purchasing power for investment accounts (docs/domain/investments.md#inflation).
 * A rate is an integer in millionths of a percent, effective per year, like the returns. Only the
 * *price ratio* between two days needs a fractional power; amounts are converted with it in exact
 * BigInt arithmetic and rounded half up, so no float touches an amount.
 */
import type { InvestmentProjection } from "./investment.ts";
import { RATE_PER_PERCENT } from "./loan.ts";

/** The ECB's target, the expected inflation of a budget that has not chosen another. */
export const DEFAULT_EXPECTED_INFLATION = 2 * RATE_PER_PERCENT;

/** How prices develop: the expected rate per year. */
export interface PriceModel {
  rate: number;
}

const RATIO_SCALE = 1_000_000_000_000_000n;

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/** The price level on `to` relative to the one on `from` (1 = unchanged, `to` may be earlier). */
export function priceRatio(model: PriceModel, from: string, to: string): number {
  const years = (dayNumber(to) - dayNumber(from)) / 365;
  return (1 + model.rate / (100 * RATE_PER_PERCENT)) ** years;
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
