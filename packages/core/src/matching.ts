/**
 * Matching an imported bank transaction to one the user entered by hand (ADR 0011).
 *
 * The caller passes only eligible candidates (same account, no import id yet, not a starting
 * balance); this decides whether exactly one of them is "the same" transaction.
 */

/** How far apart (in days) the entered and the booked date of one transaction may be. */
export const MATCH_WINDOW_DAYS = 10;

export interface MatchSubject {
  /** Calendar date "YYYY-MM-DD". */
  date: string;
  /** Signed minor units. */
  amount: number;
}

export interface MatchCandidate<Id = string> extends MatchSubject {
  id: Id;
}

const DAY_MS = 86_400_000;

/** Whole days from `a` to `b` (both "YYYY-MM-DD"); calendar arithmetic in UTC, no DST. */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
}

/** `date` moved by `days` (may be negative), as "YYYY-MM-DD". */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The id of the only candidate with the same amount within ±{@link MATCH_WINDOW_DAYS} days,
 * or null when there is none or more than one (the user sorts those out).
 */
export function findMatch<Id>(
  imported: MatchSubject,
  candidates: readonly MatchCandidate<Id>[],
): Id | null {
  let found: Id | null = null;
  for (const candidate of candidates) {
    if (candidate.amount !== imported.amount) continue;
    if (Math.abs(daysBetween(candidate.date, imported.date)) > MATCH_WINDOW_DAYS) continue;
    if (found !== null) return null;
    found = candidate.id;
  }
  return found;
}

/**
 * Is the next occurrence of a schedule (ADR 0013) a candidate for an import? Occurrences up to
 * today are entered before each sync, so only those due within the next
 * {@link MATCH_WINDOW_DAYS} days can still be pending: the bank may book before the due date.
 */
export function isPendingOccurrence(nextDate: string, today: string): boolean {
  return nextDate > today && nextDate <= addDays(today, MATCH_WINDOW_DAYS);
}
