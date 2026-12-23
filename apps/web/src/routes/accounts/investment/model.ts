/** What the investment screen derives from the server's view; the maths itself is in core. */
import {
  addDays,
  dateIn,
  type InvestmentProjectionInput,
  type InvestmentRow,
  type PlanTarget,
  type PriceModel,
  priceRatio,
  projectInvestment,
  type Resolution,
  type Savings,
  scaleByRatio,
  targetAmountOn,
  wholeMonthsBetween,
} from "@budget-budget/core";
import type { InvestmentTerms, InvestmentView } from "./queries.ts";

/** Whether the savings mode "from scheduled transactions" can be used. */
export const schedulesAvailable = (schedules: InvestmentView["schedules"]) =>
  schedules.monthly.length > 0 && schedules.otherCount === 0 && schedules.day !== null;

/**
 * The monthly savings: the fixed amount, or the monthly schedules. Without stored terms the
 * schedules are used if there are any, otherwise nothing is saved.
 */
export function monthlySavings(view: InvestmentView): Savings {
  const terms = view.terms;
  // The yearly increase applies to both modes, in the projection only.
  const growth =
    terms && terms.savingsGrowth > 0
      ? { growth: { rate: terms.savingsGrowth, month: terms.savingsGrowthMonth } }
      : {};
  if (terms?.savingsMode === "fixed") {
    return { amount: terms.savingsAmount ?? 0, day: terms.savingsDay, ...growth };
  }
  if (schedulesAvailable(view.schedules) && view.schedules.day !== null) {
    return { amount: view.schedules.total, day: view.schedules.day, ...growth };
  }
  return { amount: 0, day: terms?.savingsDay ?? 1, ...growth };
}

export type RateSource = "expected" | "historical";

/** The return the projection and the simulator use: the expected one, else the historical one. */
export function usedReturn(view: InvestmentView): { rate: number; source: RateSource } | null {
  const expected = view.terms?.expectedReturn;
  if (expected !== null && expected !== undefined) return { rate: expected, source: "expected" };
  if (view.historicalReturn !== null) return { rate: view.historicalReturn, source: "historical" };
  return null;
}

/** The volatility of the range: the expected one, else the historical one. 0 or none: no range. */
export function usedVolatility(view: InvestmentView): { rate: number; source: RateSource } | null {
  const expected = view.terms?.expectedVolatility;
  if (expected !== null && expected !== undefined) {
    return expected > 0 ? { rate: expected, source: "expected" } : null;
  }
  const historical = view.historicalVolatility;
  return historical ? { rate: historical, source: "historical" } : null;
}

export function planTarget(terms: InvestmentTerms | null): PlanTarget {
  if (terms?.targetKind === "amount" && terms.targetAmount !== null) {
    return {
      kind: "amount",
      amount: terms.targetAmount,
      ...(terms.targetPriceBasis && { priceBasis: terms.targetPriceBasis }),
    };
  }
  if (terms?.targetKind === "date" && terms.targetDate !== null) {
    return { kind: "date", date: terms.targetDate };
  }
  return { kind: "default" };
}

/** The input of the projection, or null without a return to project with. */
export const inflationOf = (view: InvestmentView): PriceModel => ({
  rate: view.expectedInflation,
  index: view.inflation.index,
});

/**
 * The history in today's purchasing power, from the start of the index on: the value of each
 * month's end and the contributions up to then. Null without a current index.
 */
export function realHistory(view: InvestmentView): InvestmentView["months"] | null {
  const { dataStart, status } = view.inflation;
  if (status !== "ok" || !dataStart) return null;
  const prices = inflationOf(view);
  const toToday = (amount: number, date: string) =>
    scaleByRatio(amount, priceRatio(prices, date, view.today));
  const flows = view.contributions.map((f) => ({
    date: f.date,
    amount: toToday(f.amount, f.date),
  }));
  const currentMonth = view.today.slice(0, 7);
  return view.months
    .filter((m) => m.month >= dataStart)
    .map((m) => {
      const end = m.month === currentMonth ? view.today : periodEnd(m.month);
      return {
        month: m.month,
        contributed: flows.reduce((sum, f) => (f.date <= end ? sum + f.amount : sum), 0),
        balance: toToday(m.balance, end),
      };
    });
}

export function projectionInput(view: InvestmentView): InvestmentProjectionInput | null {
  const used = usedReturn(view);
  return used ? savingPhase(view, used.rate) : null;
}

/** The saving phase at `rate`; null: no return. */
function savingPhase(view: InvestmentView, rate: number | null): InvestmentProjectionInput {
  return {
    today: view.today,
    balance: view.balance,
    contributed: view.contributed,
    rate,
    booking: {
      frequency: view.terms?.bookingFrequency ?? "monthly",
      day: view.terms?.bookingDay ?? 1,
    },
    accruedFrom: view.accruedFrom,
    savings: monthlySavings(view),
    target: planTarget(view.terms),
    inflation: inflationOf(view),
  };
}

/**
 * The value and the acquisition costs the withdrawals start with on `start`: saving goes on until
 * the day before (docs/adr/0104-withdrawal-plan-and-taxes.md).
 */
export function withdrawalStart(
  view: InvestmentView,
  start: string,
): { value: number; basis: number } {
  const last = addDays(start, -1);
  if (last <= view.today) return { value: view.balance, basis: view.contributed };
  const projection = projectInvestment({
    ...savingPhase(view, usedReturn(view)?.rate ?? null),
    target: { kind: "date", date: last },
  });
  return {
    value: projection.endValue,
    basis: view.contributed + projection.addedContribution,
  };
}

/** The first date after `today` the monthly savings are made on. */
export function nextSavingsDate(today: string, day: number): string {
  const [y = 0, m = 1] = today.split("-").map(Number);
  const thisMonth = dateIn(y, m, day);
  return thisMonth > today ? thisMonth : dateIn(m === 12 ? y + 1 : y, (m % 12) + 1, day);
}

/** Monthly up to a horizon of five years, yearly beyond. */
export function defaultResolution(today: string, endDate: string): Resolution {
  return wholeMonthsBetween(today, endDate) <= 60 ? "month" : "year";
}

/** The last day of "2026-10" or "2026". */
export function periodEnd(key: string): string {
  const [y = 0, m = 12] = key.split("-").map(Number);
  return dateIn(y, m, 31);
}

/**
 * The month the balance first reached the target, or null. A target in purchasing power only
 * counts from its price basis on.
 */
export function monthReached(
  months: InvestmentView["months"],
  target: { amount: number; priceBasis?: string | undefined },
  inflation: PriceModel,
): string | null {
  const from = target.priceBasis?.slice(0, 7) ?? "";
  return (
    months.find(
      (m) => m.month >= from && m.balance >= targetAmountOn(target, periodEnd(m.month), inflation),
    )?.month ?? null
  );
}

export interface ChartPoint {
  /** "2026-11" or "2026". */
  key: string;
  /** The actual history. */
  contributed?: number;
  gain?: number;
  /** The projection of the plan. */
  projContributed?: number;
  projGain?: number;
  /** The total value of the simulator's scenario. */
  scenarioValue?: number;
  /** The pessimistic and optimistic value (ADR 0103). */
  rangeLow?: number;
  rangeHigh?: number;
  /** The target amount of that day, when it is not the same all along. */
  target?: number;
}

/**
 * The chart's points: the actual history up to this month (or year), then the projection after
 * it. The current period shows what is true today, so that history and projection never stack on
 * top of each other.
 */
export function chartPoints(input: {
  months: InvestmentView["months"];
  today: string;
  resolution: Resolution;
  plan: readonly InvestmentRow[];
  scenario?: readonly InvestmentRow[] | undefined;
  /** Without a history: start the projection at today's values (purchasing power view). */
  startAt?: { contributed: number; balance: number } | undefined;
  /** The range around the path, by row key. */
  range?: ReadonlyMap<string, { low: number; high: number }> | undefined;
  /** Today's value, where the range starts. */
  balance?: number | undefined;
  /** The target amount on a date, for a target line that rises or falls. */
  targetOn?: ((date: string) => number) | undefined;
}): ChartPoint[] {
  const { today, resolution, plan, scenario, startAt, targetOn, range, balance } = input;
  const months = startAt ? [] : input.months;
  const currentKey = resolution === "month" ? today.slice(0, 7) : today.slice(0, 4);
  const points = new Map<string, ChartPoint>();
  for (const m of months) {
    const key = resolution === "month" ? m.month : m.month.slice(0, 4);
    if (key > currentKey) continue;
    // Later months of a year overwrite earlier ones: the value at the end of the year.
    points.set(key, { key, contributed: m.contributed, gain: m.balance - m.contributed });
  }
  if (startAt) {
    points.set(currentKey, {
      key: currentKey,
      projContributed: startAt.contributed,
      projGain: startAt.balance - startAt.contributed,
    });
  }
  const now = points.get(currentKey);
  for (const row of plan) {
    if (row.key <= currentKey) continue;
    points.set(row.key, {
      key: row.key,
      projContributed: row.cumContribution,
      projGain: row.cumGain,
    });
  }
  if (scenario) {
    if (now) {
      now.scenarioValue = startAt ? startAt.balance : (now.contributed ?? 0) + (now.gain ?? 0);
    }
    for (const row of scenario) {
      if (row.key <= currentKey) continue;
      points.set(row.key, { ...points.get(row.key), key: row.key, scenarioValue: row.value });
    }
  }
  const sorted = [...points.values()].sort((a, b) => a.key.localeCompare(b.key));
  if (range) {
    for (const point of sorted) {
      const spread =
        point.key === currentKey && balance !== undefined
          ? { low: balance, high: balance }
          : point.key > currentKey
            ? range.get(point.key)
            : undefined;
      if (spread) {
        point.rangeLow = spread.low;
        point.rangeHigh = spread.high;
      }
    }
  }
  if (targetOn) {
    for (const point of sorted) {
      point.target = targetOn(point.key === currentKey ? today : periodEnd(point.key));
    }
  }
  return sorted;
}

/** The name of the month 1-12 in the UI language. */
export const monthName = (month: number, locale: string) =>
  new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(2000, month - 1, 1)),
  );
