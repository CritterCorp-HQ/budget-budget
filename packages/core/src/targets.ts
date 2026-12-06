/**
 * Category targets (docs/domain/budgeting.md#targets, ADR 0015): how much still has to be
 * assigned in a month to reach a goal, and how far along the category is. Pure functions over
 * numbers the month summary already has; nothing here moves money.
 */
import { addDays } from "./matching.ts";
import type { MinorUnits } from "./money.ts";
import { addMonths, type MonthKey } from "./month.ts";
import { addMonthsClamped } from "./recurrence.ts";

export type SetAsideUnit = "weeks" | "months" | "years";

type SetAside = {
  type: "set_aside";
  amount: MinorUnits;
  unit: SetAsideUnit;
  count: number;
  due: string;
};
export type RefillUnit = "weeks" | "months" | "years";
type Refill = {
  type: "refill";
  amount: MinorUnits;
  unit: RefillUnit;
  count: number;
  due: string;
};

export type TargetDefinition =
  /** Have `amount` available. No monthly need. */
  | { type: "balance"; amount: MinorUnits }
  /** Have `amount` available by the end of `month`. */
  | { type: "balance_by_date"; amount: MinorUnits; month: MonthKey }
  /** Set `amount` aside every `count` `unit`s; `due` is the next due date (YYYY-MM-DD). */
  | SetAside
  /**
   * Top up to `amount`. Every month (`count` 1): in each month. Longer periods (months, years):
   * spread over the `count` months (`count` years) ending with the due month, the month of `due`
   * plus multiples of the period. Weeks: `amount` for every refill date (`due` plus multiples of
   * `count` weeks) of the month.
   */
  | Refill;

export type TargetType = TargetDefinition["type"];

/** What the month summary knows about a category in month m. */
export interface TargetInputs {
  /** Balance at the end of m (`available(c, m)`). */
  available: MinorUnits;
  /** Balance the category enters m with (`available(c, m − 1)`); may be negative. */
  start: MinorUnits;
  /** Assigned in m. */
  assigned: MinorUnits;
  /** Net movement of transactions in m (negative: spent). */
  activity: MinorUnits;
  /**
   * Set aside over longer periods only: assigned in the months strictly after
   * {@link assignedWindowStart} and before m (the current period so far).
   */
  assignedSincePeriodStart: MinorUnits;
}

export interface TargetStatus {
  needed: MinorUnits;
  /** 0..1, or null when there is nothing to measure (a weekly target without a due date in m). */
  progress: number | null;
  /** Nothing more needs to be assigned (balance: the balance is reached). */
  funded: boolean;
  /**
   * A refill target was reached in m and everything has been spent again (available is exactly
   * 0): done and no longer relevant this month.
   */
  used: boolean;
}

const monthOf = (date: string): MonthKey => date.slice(0, 7) as MonthKey;
const monthIndex = (month: string) =>
  Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
/** Months from `a` to `b` (negative when `b` is earlier). */
const monthsBetween = (a: string, b: string) => monthIndex(b) - monthIndex(a);
/** What left the category in m; refunds don't count against it. */
const spentIn = (i: TargetInputs) => Math.max(0, -i.activity);
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;
const lastDayOf = (month: MonthKey) => addDays(`${addMonths(month, 1)}-01`, -1);

type Periodic = SetAside | Refill;

/** The due date moved by `k` periods, computed from the date itself (no drift of the day). */
function shift(t: Periodic, k: number): string {
  if (t.unit === "weeks") return addDays(t.due, 7 * t.count * k);
  return addMonthsClamped(t.due, (t.unit === "years" ? 12 : 1) * t.count * k);
}

/** Due dates of a weekly target within month m. */
function dueDatesIn(t: { due: string; count: number }, month: MonthKey): number {
  const step = 7 * t.count;
  const d = dayNumber(t.due);
  return (
    Math.floor((dayNumber(lastDayOf(month)) - d) / step) -
    Math.ceil((dayNumber(`${month}-01`) - d) / step) +
    1
  );
}

/** Weekly and monthly (every month) set-asides count their due dates in m instead of spreading. */
const countsDueDates = (t: SetAside) =>
  t.unit === "weeks" || (t.unit === "months" && t.count === 1);

/**
 * The due date of the period m falls into: the first `due + k periods` (k ≥ 0) in month m or
 * later. Months before the first due date belong to that first period.
 */
function periodDue(t: Periodic, month: MonthKey): string {
  let k = 0;
  if (monthOf(t.due) < month) {
    const periodMonths = (t.unit === "years" ? 12 : 1) * t.count;
    // Month-based estimate (never too high), then step forward.
    k = Math.max(0, Math.floor(monthsBetween(t.due, month) / periodMonths) - 1);
    while (monthOf(shift(t, k)) < month) k++;
  }
  return shift(t, k);
}

/**
 * For a set-aside over longer periods: the month of the previous due date. What was assigned in
 * the months after it and before `month` counts towards the current period. Null for all other
 * targets.
 */
export function assignedWindowStart(t: TargetDefinition, month: MonthKey): MonthKey | null {
  if (t.type !== "set_aside" || countsDueDates(t)) return null;
  const previous = { ...t, due: periodDue(t, month) };
  return monthOf(shift(previous, -1));
}

const monthsLeftUntil = (dueMonth: string, month: MonthKey) =>
  Math.max(1, monthsBetween(month, dueMonth) + 1);

/** Refill over months/years: every month (`count` 1) is its own period, nothing is spread. */
const spreadsRefill = (t: Refill) => t.unit === "years" || (t.unit === "months" && t.count > 1);

/**
 * Spread refill: the months left until the due month (included) when m lies in the window of
 * the `period` months ending with it, otherwise null (before the first window).
 */
function refillMonthsLeft(t: Refill, month: MonthKey): number | null {
  const period = (t.unit === "years" ? 12 : 1) * t.count;
  const dueMonth = monthOf(periodDue(t, month));
  const left = monthsBetween(month, dueMonth) + 1;
  return left <= period ? left : null;
}

/** What has to be assigned in `month` in total (before subtracting what already was). */
function required(t: TargetDefinition, i: TargetInputs, month: MonthKey): number {
  switch (t.type) {
    case "balance":
      return 0;
    case "balance_by_date":
      return Math.ceil((t.amount - i.start) / monthsLeftUntil(t.month, month));
    case "set_aside": {
      if (t.unit === "weeks") return t.amount * dueDatesIn(t, month);
      if (countsDueDates(t)) return t.amount;
      const left = monthsLeftUntil(monthOf(periodDue(t, month)), month);
      return Math.ceil((t.amount - i.assignedSincePeriodStart) / left);
    }
    case "refill": {
      if (spreadsRefill(t)) {
        const left = refillMonthsLeft(t, month);
        return left === null ? 0 : Math.ceil((t.amount - i.start) / left);
      }
      if (t.unit === "weeks") {
        const dates = dueDatesIn(t, month);
        return dates > 0 ? t.amount * dates - i.start : 0;
      }
      return t.amount - i.start;
    }
  }
}

/** How much still has to be assigned in `month` to follow the target; never negative. */
export function targetNeeded(t: TargetDefinition, i: TargetInputs, month: MonthKey): MinorUnits {
  return Math.max(0, required(t, i, month) - i.assigned);
}

/** Progress 0..1, or null when there is nothing to measure. */
export function targetProgress(
  t: TargetDefinition,
  i: TargetInputs,
  month: MonthKey,
): number | null {
  switch (t.type) {
    case "balance":
    case "balance_by_date":
      return clamp01(i.available / t.amount);
    case "refill": {
      // Spending from the pot is what it is for, so it counts as funded: available plus spent.
      const funded = i.available + spentIn(i);
      if (t.unit !== "weeks") return clamp01(funded / t.amount);
      const dates = dueDatesIn(t, month);
      return dates > 0 ? clamp01(funded / (t.amount * dates)) : null;
    }
    case "set_aside": {
      if (t.unit === "weeks") {
        const total = t.amount * dueDatesIn(t, month);
        return total > 0 ? clamp01(i.assigned / total) : null;
      }
      if (countsDueDates(t)) return clamp01(i.assigned / t.amount);
      return clamp01((i.assignedSincePeriodStart + i.assigned) / t.amount);
    }
  }
}

export function targetStatus(t: TargetDefinition, i: TargetInputs, month: MonthKey): TargetStatus {
  const needed = targetNeeded(t, i, month);
  const progress = targetProgress(t, i, month);
  return {
    needed,
    progress,
    funded: t.type === "balance" ? i.available >= t.amount : needed === 0,
    used: t.type === "refill" && progress === 1 && i.available === 0 && spentIn(i) > 0,
  };
}

/**
 * Splits `available` money over the needs in the given order (top to bottom): each need is
 * fulfilled in full while money is left, the one where it runs out gets the rest, all after it
 * nothing. Needs of zero or less and a non-positive `available` yield nothing.
 */
export function distributeNeeded(
  needs: readonly { id: string; needed: number }[],
  available: number,
): Map<string, number> {
  const result = new Map<string, number>();
  let left = available;
  for (const { id, needed } of needs) {
    if (left <= 0) break;
    if (needed <= 0) continue;
    const share = Math.min(needed, left);
    result.set(id, share);
    left -= share;
  }
  return result;
}
