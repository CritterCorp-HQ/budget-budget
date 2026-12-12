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

/** The runway averages the spending of this many full months (fewer if the budget is younger). */
export const RUNWAY_WINDOW_MONTHS = 12;

/** Days per month of the runway, in hundredths: 30.44 (a deliberate simplification). */
const RUNWAY_DAYS_PER_MONTH_CENTI = 3044;

/**
 * Whole days the `available` money lasts at the spending of `months` full months that added up to
 * `spendingTotal`: `available ÷ (spendingTotal ÷ months ÷ 30.44)`, integer math, rounded.
 * Null if nothing was spent (no value, not infinity); 0 if there is no money (≤ 0).
 */
export function runwayDays(
  available: MinorUnits,
  spendingTotal: MinorUnits,
  months: number,
): number | null {
  if (spendingTotal <= 0 || months <= 0) return null;
  if (available <= 0) return 0;
  return roundDiv(available * RUNWAY_DAYS_PER_MONTH_CENTI * months, spendingTotal * 100);
}

export interface RunwayValue {
  /** Available money in minor units (can be negative). */
  available: MinorUnits;
  /** Average spending per month of the window, 0 if there is none. */
  averageSpending: MinorUnits;
  /** Whole days; null = no spending in the window, no value. */
  days: number | null;
}

export interface RunwayPoint extends RunwayValue {
  month: MonthKey;
}

export interface Runway {
  points: RunwayPoint[];
  /** As of today. */
  current: RunwayValue;
}

export interface RunwayInput {
  /** The month ends to compute. */
  months: readonly MonthKey[];
  /**
   * Monthly sums of all transactions of the selected accounts up to the last of `months`; rows
   * before the first month form the opening balance.
   */
  balances: readonly MonthlyAmount[];
  /** Balance of the selected accounts as of today. */
  availableToday: MinorUnits;
  /**
   * Spending of all on-budget accounts per month, signed like the transactions (outflows
   * negative), covering the 12 months before the first month and the months up to the current one.
   */
  spending: readonly MonthlyAmount[];
  /** The month of today: it is incomplete, so it never counts as spending. */
  currentMonth: MonthKey;
  /** The month of the budget's first transaction; earlier months don't count. Null = none yet. */
  startMonth: MonthKey | null;
}

/**
 * The runway (docs/domain/reports.md#runway-puffer): how many days the available money lasts at
 * the usual spending, per month end and as of today. The usual spending is the average of the last
 * 12 full months up to the point (up to the last full month for the current and later months),
 * counting only months since the budget started.
 */
export function runwayReport(input: RunwayInput): Runway {
  const { months, spending, currentMonth, startMonth } = input;
  const spent = new Map<MonthKey, MinorUnits>();
  for (const row of spending) spent.set(row.month, (spent.get(row.month) ?? 0) - row.amount);

  const lastFullMonth = addMonths(currentMonth, -1);
  const valueAt = (month: MonthKey, available: MinorUnits): RunwayValue => {
    const last = month < currentMonth ? month : lastFullMonth;
    const windowStart = addMonths(last, 1 - RUNWAY_WINDOW_MONTHS);
    const first = startMonth !== null && startMonth > windowStart ? startMonth : windowStart;
    const window = startMonth === null ? [] : monthRange(first, last);
    const total = window.reduce((sum, m) => sum + (spent.get(m) ?? 0), 0);
    return {
      available,
      averageSpending: window.length === 0 ? 0 : averagePerMonth(total, window.length),
      days: runwayDays(available, total, window.length),
    };
  };

  const firstMonth = months[0];
  let balance = 0;
  const upcoming = new Map<MonthKey, MinorUnits>();
  for (const row of input.balances) {
    if (firstMonth === undefined || row.month < firstMonth) balance += row.amount;
    else upcoming.set(row.month, (upcoming.get(row.month) ?? 0) + row.amount);
  }
  const points = months.map((month): RunwayPoint => {
    balance += upcoming.get(month) ?? 0;
    // The current month's point is today's value, so the chart ends where "today" starts.
    return { month, ...valueAt(month, month === currentMonth ? input.availableToday : balance) };
  });
  return { points, current: valueAt(currentMonth, input.availableToday) };
}
