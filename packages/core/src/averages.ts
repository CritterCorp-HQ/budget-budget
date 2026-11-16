/**
 * Quick budgeting by history (docs/domain/budgeting.md#quick-budgeting-by-history): the average
 * a category was assigned or spent over the months before a month.
 *
 * Works on the same per-month sums as `summarizeMonth` (the server aggregates in SQL).
 */
import type { CategoryAmount } from "./budget.ts";
import type { MinorUnits } from "./money.ts";
import { addMonths, type MonthKey } from "./month.ts";

/** Months averaged by the "last 3 months" options. */
export const RECENT_MONTHS = 3;

export interface HistoryAverage {
  /** Average assigned per month (never negative). */
  assigned: MinorUnits;
  /** Average spent (outflow, refunds netted out) per month (never negative). */
  spent: MinorUnits;
}

export interface CategoryAverages {
  last3: HistoryAverage;
  all: HistoryAverage;
}

export interface HistoryAverages {
  /** How many months each average is over; 0 = no history before the month, all averages are 0. */
  months: { last3: number; all: number };
  categories: Record<string, CategoryAverages>;
}

/** Number of months from `from` up to, but not including, `to` (0 if `from` is not before `to`). */
export function monthsBetween(from: MonthKey, to: MonthKey): number {
  const index = (key: MonthKey) => {
    const [year = "0", month = "1"] = key.split("-");
    return Number(year) * 12 + Number(month) - 1;
  };
  return Math.max(0, index(to) - index(from));
}

/** `sum ÷ count`, rounded up to the minor unit; 0 for a sum of 0 or less or no months. */
export function averageUp(sum: MinorUnits, count: number): MinorUnits {
  if (sum <= 0 || count <= 0) return 0;
  const rest = sum % count;
  return (sum - rest) / count + (rest > 0 ? 1 : 0);
}

/**
 * Averages per category over the full months before `month`. "Last 3" is the three months right
 * before it, "all" starts at `firstMonth` (the earliest month of the budget with a transaction or
 * an assignment). With fewer months of history the average is over the months there are, months
 * without data inside that span count as zero. `activity` is the category activity as shown on the
 * budget screen; spent is its negation, summed over the months and clamped at 0 (a net refund is
 * not a negative amount to assign). `categoryIds` makes sure every category gets an entry.
 */
export function historyAverages(
  data: {
    assigned: readonly CategoryAmount[];
    activity: readonly CategoryAmount[];
    firstMonth: MonthKey | null;
  },
  month: MonthKey,
  categoryIds: Iterable<string> = [],
): HistoryAverages {
  const all = data.firstMonth === null ? 0 : monthsBetween(data.firstMonth, month);
  const last3 = Math.min(RECENT_MONTHS, all);
  const recentFrom = addMonths(month, -last3);
  const allFrom = addMonths(month, -all);

  const sums: Record<string, { a3: number; s3: number; aAll: number; sAll: number }> = {};
  const sum = (id: string) => {
    sums[id] ??= { a3: 0, s3: 0, aAll: 0, sAll: 0 };
    return sums[id];
  };
  for (const id of categoryIds) sum(id);
  for (const { categoryId, month: m, amount } of data.assigned) {
    if (m >= month || m < allFrom) continue;
    const s = sum(categoryId);
    s.aAll += amount;
    if (m >= recentFrom) s.a3 += amount;
  }
  for (const { categoryId, month: m, amount } of data.activity) {
    if (m >= month || m < allFrom) continue;
    const s = sum(categoryId);
    s.sAll -= amount;
    if (m >= recentFrom) s.s3 -= amount;
  }

  const categories: Record<string, CategoryAverages> = {};
  for (const [id, s] of Object.entries(sums)) {
    categories[id] = {
      last3: { assigned: averageUp(s.a3, last3), spent: averageUp(s.s3, last3) },
      all: { assigned: averageUp(s.aAll, all), spent: averageUp(s.sAll, all) },
    };
  }
  return { months: { last3, all }, categories };
}
