/** What the investment screen derives from the server's view; the maths itself is in core. */
import {
  dateIn,
  type InvestmentProjectionInput,
  type InvestmentRow,
  type PlanTarget,
  type Resolution,
  type Savings,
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

export function planTarget(terms: InvestmentTerms | null): PlanTarget {
  if (terms?.targetKind === "amount" && terms.targetAmount !== null) {
    return { kind: "amount", amount: terms.targetAmount };
  }
  if (terms?.targetKind === "date" && terms.targetDate !== null) {
    return { kind: "date", date: terms.targetDate };
  }
  return { kind: "default" };
}

/** The input of the projection, or null without a return to project with. */
export function projectionInput(view: InvestmentView): InvestmentProjectionInput | null {
  const used = usedReturn(view);
  if (!used) return null;
  return {
    today: view.today,
    balance: view.balance,
    contributed: view.contributed,
    rate: used.rate,
    booking: {
      frequency: view.terms?.bookingFrequency ?? "monthly",
      day: view.terms?.bookingDay ?? 1,
    },
    accruedFrom: view.accruedFrom,
    savings: monthlySavings(view),
    target: planTarget(view.terms),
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

/** The month the balance first reached `amount`, or null. */
export function monthReached(months: InvestmentView["months"], amount: number): string | null {
  return months.find((m) => m.balance >= amount)?.month ?? null;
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
}): ChartPoint[] {
  const { months, today, resolution, plan, scenario } = input;
  const currentKey = resolution === "month" ? today.slice(0, 7) : today.slice(0, 4);
  const points = new Map<string, ChartPoint>();
  for (const m of months) {
    const key = resolution === "month" ? m.month : m.month.slice(0, 4);
    if (key > currentKey) continue;
    // Later months of a year overwrite earlier ones: the value at the end of the year.
    points.set(key, { key, contributed: m.contributed, gain: m.balance - m.contributed });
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
    if (now) now.scenarioValue = (now.contributed ?? 0) + (now.gain ?? 0);
    for (const row of scenario) {
      if (row.key <= currentKey) continue;
      points.set(row.key, { ...points.get(row.key), key: row.key, scenarioValue: row.value });
    }
  }
  return [...points.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/** The name of the month 1-12 in the UI language. */
export const monthName = (month: number, locale: string) =>
  new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(2000, month - 1, 1)),
  );
