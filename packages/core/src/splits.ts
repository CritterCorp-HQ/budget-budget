/**
 * Split transactions (docs/adr/0014-split-transactions.md): one payment, several categories.
 * The lines' signed amounts add up exactly to the transaction's amount; money is integer minor
 * units, so "exactly" is meant literally.
 */

/** Fewest lines a split has; with one line it would just be a categorized transaction. */
export const MIN_SPLIT_LINES = 2;

/** What is still to be distributed: `total` minus the lines so far. 0 means the split is complete. */
export function splitRemainder(total: number, lines: readonly { amount: number }[]): number {
  return total - lines.reduce((sum, line) => sum + line.amount, 0);
}

export type SplitProblem = "too_few_lines" | "sum_mismatch";

/** Null if `lines` form a valid split of `total`, else what is wrong. */
export function validateSplit(
  total: number,
  lines: readonly { amount: number }[],
): SplitProblem | null {
  if (lines.length < MIN_SPLIT_LINES) return "too_few_lines";
  if (splitRemainder(total, lines) !== 0) return "sum_mismatch";
  return null;
}
