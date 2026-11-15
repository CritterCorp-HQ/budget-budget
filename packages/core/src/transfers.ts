/**
 * Transfers between a budget's own accounts (docs/adr/0012-transfers.md).
 *
 * A transfer is two transactions, one per account. Whether a half may carry a category depends
 * only on the two accounts: money that leaves or enters the budget (on-budget <-> tracking) is
 * spending or income for the on-budget side; money moving between two on-budget accounts is
 * neither.
 */

/**
 * May the half of a transfer in the account `own` carry a category? Only the on-budget half of
 * a transfer to a tracking account does.
 */
export function transferCategoryAllowed(ownOnBudget: boolean, otherOnBudget: boolean): boolean {
  return ownOnBudget && !otherOnBudget;
}

export interface ReviewSubject {
  onBudget: boolean;
  approved: boolean;
  categoryId: string | null;
  /** Null when the transaction is not a transfer half. */
  transfer: { otherOnBudget: boolean } | null;
  /** The categories of the lines of a split (ADR 0014); absent or empty for a normal transaction. */
  splits?: readonly { categoryId: string | null }[];
}

/**
 * Does the transaction wait for the user's review (ADR 0011, 0012)? On-budget, and not yet
 * approved or without a category - except that a transfer half needs no category unless the
 * other account is a tracking account. A split needs review if any of its lines has no category.
 */
export function needsReview(t: ReviewSubject): boolean {
  if (!t.onBudget) return false;
  if (!t.approved) return true;
  if (t.splits && t.splits.length > 0) return t.splits.some((line) => line.categoryId === null);
  if (t.categoryId !== null) return false;
  return t.transfer === null || !t.transfer.otherOnBudget;
}
