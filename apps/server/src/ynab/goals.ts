/**
 * YNAB goals -> category targets (ADR 0015, ADR 0017). Pure and best-effort: a goal that has no
 * counterpart is reported, never approximated.
 *
 * | YNAB                                        | Target                                           |
 * | ------------------------------------------- | ------------------------------------------------ |
 * | TB (target balance)                         | balance                                          |
 * | TBD (target balance by date)                | balance by date (month of the target date)       |
 * | MF (monthly funding)                        | set aside, every month                           |
 * | NEED, "set aside" (needs whole amount)      | set aside, every cadence                         |
 * | NEED, "refill up to"                        | refill, every cadence (months; years x 12)       |
 * | NEED, weekly "refill up to"                 | refill, every N weeks (due: target date/weekday) |
 * | NEED without repetition (cadence 0)         | balance by date (month of the due date)          |
 * | DEBT (monthly payment)                      | set aside, every month (ADR 0020)                |
 * | unknown types, no amount or due date        | skipped                                          |
 */
import { addDays } from "@budget-budget/core";

export type PlanTargetDefinition =
  | { type: "balance"; amount: number }
  | { type: "balance_by_date"; amount: number; month: string }
  | {
      type: "set_aside";
      amount: number;
      unit: "weeks" | "months" | "years";
      count: number;
      due: string;
    }
  | { type: "refill"; amount: number; unit: "weeks" | "months"; count: number; due: string };

export type GoalResult =
  | { ok: true; target: PlanTargetDefinition }
  | { ok: false; code: "goal_unsupported" | "goal_incomplete"; detail: string };

export interface GoalInput {
  goal_type?: string | null | undefined;
  goal_needs_whole_amount?: boolean | null | undefined;
  goal_day?: number | null | undefined;
  goal_cadence?: number | null | undefined;
  goal_cadence_frequency?: number | null | undefined;
  goal_target_date?: string | null | undefined;
  goal_target_month?: string | null | undefined;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_SET_ASIDE_COUNT = 520;
const MAX_REFILL_COUNT = 120;

const daysInMonth = (year: number, month: number) =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();

/** `day` of the month `YYYY-MM` (clamped; null = last day, like YNAB's goal_day). */
function dayInMonth(month: string, day: number | null | undefined): string {
  const [y = 0, m = 1] = month.split("-").map(Number);
  const last = daysInMonth(y, m);
  const d = day === null || day === undefined ? last : Math.min(Math.max(day, 1), last);
  return `${month}-${String(d).padStart(2, "0")}`;
}

/** The next date on or after `today` that falls on weekday `dow` (0 = Sunday). */
function nextWeekday(today: string, dow: number): string {
  const [y = 0, m = 1, d = 1] = today.split("-").map(Number);
  const current = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return addDays(today, (dow - current + 7) % 7);
}

type Period = { unit: "weeks" | "months" | "years"; count: number } | null;

/** YNAB's `goal_cadence` / `goal_cadence_frequency` as a period; null = does not repeat/unknown. */
function period(cadence: number, frequency: number): Period {
  const freq = Math.max(1, frequency);
  if (cadence === 1) return { unit: "months", count: freq };
  if (cadence === 2) return { unit: "weeks", count: freq };
  if (cadence >= 3 && cadence <= 12) return { unit: "months", count: cadence - 1 };
  if (cadence === 13) return { unit: "years", count: freq };
  if (cadence === 14) return { unit: "years", count: 2 };
  return null;
}

/**
 * @param amount the goal's target amount in minor units
 * @param today today's date (`YYYY-MM-DD`), used where YNAB gives only a day of month or week
 */
export function mapGoal(goal: GoalInput, amount: number | null, today: string): GoalResult {
  const type = goal.goal_type;
  if (type !== "TB" && type !== "TBD" && type !== "MF" && type !== "DEBT" && type !== "NEED") {
    return { ok: false, code: "goal_unsupported", detail: `goal type ${type}` };
  }
  if (amount === null || amount <= 0) {
    return { ok: false, code: "goal_incomplete", detail: "no positive target amount" };
  }
  const currentMonth = today.slice(0, 7);
  const targetDate = [goal.goal_target_date, goal.goal_target_month].find(
    (d): d is string => typeof d === "string" && DATE.test(d),
  );

  if (type === "TB") return { ok: true, target: { type: "balance", amount } };

  if (type === "TBD") {
    if (!targetDate) return { ok: false, code: "goal_incomplete", detail: "no target date" };
    return {
      ok: true,
      target: { type: "balance_by_date", amount, month: targetDate.slice(0, 7) },
    };
  }

  // A debt goal is the monthly payment: the same arithmetic as a monthly set-aside.
  if (type === "MF" || type === "DEBT") {
    const due = dayInMonth(currentMonth, goal.goal_day);
    return { ok: true, target: { type: "set_aside", amount, unit: "months", count: 1, due } };
  }

  // NEED
  const cadence = goal.goal_cadence ?? 0;
  const frequency = goal.goal_cadence_frequency ?? 1;
  if (cadence === 0) {
    if (!targetDate) return { ok: false, code: "goal_incomplete", detail: "no due date" };
    return {
      ok: true,
      target: { type: "balance_by_date", amount, month: targetDate.slice(0, 7) },
    };
  }
  const p = period(cadence, frequency);
  if (!p) return { ok: false, code: "goal_unsupported", detail: `cadence ${cadence}` };
  const wholeAmount = goal.goal_needs_whole_amount;
  if (wholeAmount !== true && wholeAmount !== false) {
    return { ok: false, code: "goal_incomplete", detail: "set aside or refill is not stated" };
  }

  if (wholeAmount) {
    if (p.count > MAX_SET_ASIDE_COUNT) {
      return { ok: false, code: "goal_unsupported", detail: "period too long" };
    }
    let due = targetDate;
    if (!due && p.unit === "months" && p.count === 1) {
      due = dayInMonth(currentMonth, goal.goal_day);
    } else if (
      !due &&
      p.unit === "weeks" &&
      goal.goal_day !== null &&
      goal.goal_day !== undefined
    ) {
      due = nextWeekday(today, goal.goal_day);
    }
    if (!due) return { ok: false, code: "goal_incomplete", detail: "no due date" };
    return { ok: true, target: { type: "set_aside", amount, unit: p.unit, count: p.count, due } };
  }

  if (p.unit === "weeks") {
    if (p.count > MAX_SET_ASIDE_COUNT) {
      return { ok: false, code: "goal_unsupported", detail: "period too long" };
    }
    let due = targetDate;
    if (!due && goal.goal_day !== null && goal.goal_day !== undefined) {
      due = nextWeekday(today, goal.goal_day);
    }
    if (!due) return { ok: false, code: "goal_incomplete", detail: "no due date" };
    return {
      ok: true,
      target: { type: "refill", amount, unit: "weeks", count: p.count, due },
    };
  }
  // Refill in months: the first month of a period.
  const months = p.unit === "years" ? p.count * 12 : p.count;
  if (months > MAX_REFILL_COUNT) {
    return { ok: false, code: "goal_unsupported", detail: "period too long" };
  }
  const month = targetDate ? targetDate.slice(0, 7) : months === 1 ? currentMonth : null;
  if (!month) return { ok: false, code: "goal_incomplete", detail: "no due date" };
  return {
    ok: true,
    target: { type: "refill", amount, unit: "months", count: months, due: `${month}-01` },
  };
}
