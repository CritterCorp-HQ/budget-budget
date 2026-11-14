/**
 * Date arithmetic of scheduled transactions (docs/adr/0013-scheduled-transactions.md).
 *
 * A schedule has an `anchorDate` (where the series started), the `nextDate` (its next
 * occurrence, always a member of the series) and a frequency. Monthly and yearly series are
 * computed from the *anchor*, never from the previous occurrence, so a schedule that starts on
 * Jan 31 gives Feb 28, Mar 31, Apr 30 instead of drifting to the 28th.
 */
import { addDays } from "./matching.ts";

export type FrequencyUnit = "once" | "day" | "week" | "month" | "year";

export interface Recurrence {
  anchorDate: string;
  nextDate: string;
  unit: FrequencyUnit;
  /** Every `interval` units; ≥ 1, ignored for "once". */
  interval: number;
  /** Last date an occurrence may have (inclusive), or null for none. */
  endDate: string | null;
}

/** Hard stop for catch-up loops, so a bad row can't spin forever. */
export const MAX_OCCURRENCES = 10_000;

const parts = (date: string) => {
  const [y = 0, m = 1, d = 1] = date.split("-").map(Number);
  return { y, m, d };
};
const pad = (n: number, width: number) => String(n).padStart(width, "0");
const daysInMonth = (year: number, month: number) =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();

/** `date` moved by `months` (may be negative); the day is clamped to the target month's length. */
export function addMonthsClamped(date: string, months: number): string {
  const { y, m, d } = parts(date);
  const total = y * 12 + (m - 1) + months;
  const year = Math.floor(total / 12);
  const month = (((total % 12) + 12) % 12) + 1;
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(Math.min(d, daysInMonth(year, month)), 2)}`;
}

/** Whole calendar months from `a` to `b`, ignoring the day of month. */
function monthsBetween(a: string, b: string): number {
  const pa = parts(a);
  const pb = parts(b);
  return (pb.y - pa.y) * 12 + (pb.m - pa.m);
}

/**
 * The occurrence after `r.nextDate`, or null for a one-off schedule or when it would lie after
 * the end date.
 */
export function nextOccurrence(r: Recurrence): string | null {
  if (r.unit === "once") return null;
  const step = Math.max(1, Math.floor(r.interval));
  let next: string;
  switch (r.unit) {
    case "day":
      next = addDays(r.nextDate, step);
      break;
    case "week":
      next = addDays(r.nextDate, step * 7);
      break;
    case "month":
      next = addMonthsClamped(r.anchorDate, monthsBetween(r.anchorDate, r.nextDate) + step);
      break;
    case "year":
      next = addMonthsClamped(r.anchorDate, monthsBetween(r.anchorDate, r.nextDate) + step * 12);
      break;
  }
  // ISO dates compare as strings.
  return r.endDate !== null && next > r.endDate ? null : next;
}

/**
 * All occurrences from `r.nextDate` up to and including `until`, in order (dates after the end
 * date are not occurrences). At most `max` are returned.
 */
export function occurrencesThrough(r: Recurrence, until: string, max = MAX_OCCURRENCES): string[] {
  const found: string[] = [];
  if (r.endDate !== null && r.nextDate > r.endDate) return found;
  let current: Recurrence | null = r;
  while (current && current.nextDate <= until && found.length < max) {
    found.push(current.nextDate);
    const next = nextOccurrence(current);
    current = next === null ? null : { ...current, nextDate: next };
  }
  return found;
}

/**
 * Where a schedule stands after its occurrences up to `until` were entered: the next date left,
 * or null when the series is over (one-off, or past the end date).
 */
export function nextAfter(r: Recurrence, until: string): string | null {
  let current: Recurrence | null = r;
  let guard = 0;
  while (current && current.nextDate <= until && guard++ < MAX_OCCURRENCES) {
    const next = nextOccurrence(current);
    current = next === null ? null : { ...current, nextDate: next };
  }
  return current && current.nextDate > until ? current.nextDate : null;
}
