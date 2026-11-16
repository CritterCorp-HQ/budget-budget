/**
 * Report shaping (docs/domain/reports.md): the server aggregates transactions per month in SQL,
 * these pure functions fill gaps, add up and compute averages and shares with integer math.
 */
import type { MinorUnits } from "./money.ts";
import { addMonths, type MonthKey } from "./month.ts";

/** Longest range a report accepts. */
export const MAX_REPORT_MONTHS = 120;

/** Every month from `from` to `to`, inclusive; empty if `from` is after `to`. */
export function monthRange(from: MonthKey, to: MonthKey): MonthKey[] {
  const months: MonthKey[] = [];
  for (
    let month = from;
    month <= to && months.length <= MAX_REPORT_MONTHS;
    month = addMonths(month, 1)
  ) {
    months.push(month);
  }
  return months;
}

/** Number of months in the range, or 0 if it is empty. */
export function monthCount(from: MonthKey, to: MonthKey): number {
  const [fy, fm] = from.split("-").map(Number) as [number, number];
  const [ty, tm] = to.split("-").map(Number) as [number, number];
  return Math.max(0, (ty - fy) * 12 + (tm - fm) + 1);
}

/** `numerator / denominator` rounded half away from zero, without floating point. */
export function roundDiv(numerator: number, denominator: number): number {
  if (denominator === 0) return 0;
  const n = BigInt(numerator);
  const d = BigInt(denominator);
  const sign = n < 0n !== d < 0n ? -1n : 1n;
  const absN = n < 0n ? -n : n;
  const absD = d < 0n ? -d : d;
  return Number(sign * ((2n * absN + absD) / (2n * absD)));
}

/** Average per month in minor units, rounded to the nearest unit. */
export const averagePerMonth = (total: MinorUnits, months: number): MinorUnits =>
  roundDiv(total, months);

/** Share of `part` in `total` in basis points (1/100 of a percent); 0 unless both are positive. */
export function shareBasisPoints(part: MinorUnits, total: MinorUnits): number {
  if (total <= 0 || part <= 0) return 0;
  return roundDiv(part * 10000, total);
}

export interface MonthlyAmount {
  month: MonthKey;
  amount: MinorUnits;
}

/** One value per month of `months`, 0 where there is no row; amounts of equal months add up. */
export function fillMonths(
  months: readonly MonthKey[],
  rows: readonly MonthlyAmount[],
): MinorUnits[] {
  const byMonth = new Map<MonthKey, MinorUnits>();
  for (const row of rows) byMonth.set(row.month, (byMonth.get(row.month) ?? 0) + row.amount);
  return months.map((month) => byMonth.get(month) ?? 0);
}

export interface Series {
  perMonth: MinorUnits[];
  total: MinorUnits;
  average: MinorUnits;
}

export function seriesOf(perMonth: MinorUnits[]): Series {
  const total = perMonth.reduce((sum, value) => sum + value, 0);
  return { perMonth, total, average: averagePerMonth(total, perMonth.length) };
}

export interface SpendingRow {
  /** Null = uncategorized. */
  categoryId: string | null;
  month: MonthKey;
  /** Signed like the transactions: outflows are negative. */
  amount: MinorUnits;
}

export interface SpendingSeries extends Series {
  categoryId: string | null;
  /** Share of the total spending in basis points. */
  shareBp: number;
}

export interface Spending {
  months: MonthKey[];
  /** Per category with any activity in the range (spending positive), largest first. */
  categories: SpendingSeries[];
  total: Series;
}

/** Spending (outflows minus refunds, sign flipped to positive) per category and month. */
export function spendingReport(
  months: readonly MonthKey[],
  rows: readonly SpendingRow[],
): Spending {
  const flipped = rows.map((row) => ({ ...row, amount: -row.amount }));
  const byCategory = new Map<string | null, MonthlyAmount[]>();
  for (const row of flipped) {
    const list = byCategory.get(row.categoryId) ?? [];
    list.push(row);
    byCategory.set(row.categoryId, list);
  }
  const total = seriesOf(fillMonths(months, flipped));
  const categories = [...byCategory]
    .map(([categoryId, list]) => ({ categoryId, ...seriesOf(fillMonths(months, list)) }))
    .filter((s) => s.perMonth.some((value) => value !== 0))
    .map((s) => ({ ...s, shareBp: shareBasisPoints(s.total, total.total) }))
    .sort((a, b) => b.total - a.total);
  return { months: [...months], categories, total };
}

export interface IncomeExpense {
  months: MonthKey[];
  income: Series;
  /** Positive = money spent. */
  expense: Series;
  /** income − expense. */
  net: Series;
}

export function incomeExpenseReport(
  months: readonly MonthKey[],
  income: readonly MonthlyAmount[],
  expense: readonly MonthlyAmount[],
): IncomeExpense {
  const inc = fillMonths(months, income);
  const exp = fillMonths(
    months,
    expense.map((row) => ({ month: row.month, amount: -row.amount })),
  );
  return {
    months: [...months],
    income: seriesOf(inc),
    expense: seriesOf(exp),
    net: seriesOf(inc.map((value, i) => value - (exp[i] ?? 0))),
  };
}

export interface AccountMonthAmount {
  accountId: string;
  month: MonthKey;
  amount: MinorUnits;
}

export interface NetWorthPoint {
  month: MonthKey;
  /** Sum of the accounts whose balance is positive at the end of the month. */
  assets: MinorUnits;
  /** Sum of the negative balances (a negative number). */
  debts: MinorUnits;
  net: MinorUnits;
}

/**
 * Balance at the end of each month: per account the running sum of its monthly amounts
 * (rows before the first month form the opening balance), then split by sign.
 */
export function netWorthSeries(
  months: readonly MonthKey[],
  rows: readonly AccountMonthAmount[],
): NetWorthPoint[] {
  const first = months[0];
  const balances = new Map<string, MinorUnits>();
  const upcoming = new Map<MonthKey, AccountMonthAmount[]>();
  for (const row of rows) {
    if (first === undefined || row.month < first) {
      balances.set(row.accountId, (balances.get(row.accountId) ?? 0) + row.amount);
    } else {
      const list = upcoming.get(row.month) ?? [];
      list.push(row);
      upcoming.set(row.month, list);
    }
  }
  return months.map((month) => {
    for (const row of upcoming.get(month) ?? []) {
      balances.set(row.accountId, (balances.get(row.accountId) ?? 0) + row.amount);
    }
    let assets = 0;
    let debts = 0;
    for (const balance of balances.values()) {
      if (balance > 0) assets += balance;
      else debts += balance;
    }
    return { month, assets, debts, net: assets + debts };
  });
}
