/**
 * Debt categories (docs/adr/0020-debt-categories.md): a regular category linked to a tracking
 * account (a loan). Two rules hold for a transaction of an on-budget account:
 *
 * 1. a transaction in the debt category is a transfer to the linked account, and
 * 2. a transfer to the linked account carries the debt category.
 *
 * {@link resolveDebt} settles a change of category and/or transfer target into a pair that obeys
 * both, or says which rule the request breaks. It is pure; the caller loads the links.
 */

/** A debt category and the tracking account it is linked to. */
export interface DebtLink {
  categoryId: string;
  accountId: string;
}

export interface DebtInput {
  /** The category the transaction would have without the debt rules (the new one, else the old one). */
  categoryId: string | null;
  /** The request names a category that differs from the stored one. */
  categoryChanged: boolean;
  /** The other account of the transfer the transaction would be (null: not a transfer). */
  transferAccountId: string | null;
  /** The request names a transfer target (including "none") that differs from the stored one. */
  transferChanged: boolean;
}

export type DebtResolution =
  | { ok: true; categoryId: string | null; transferAccountId: string | null }
  /**
   * `debt_category_conflict`: the request names a debt category and a different transfer target;
   * `debt_category_locked`: the request names another category for a transfer to a debt account.
   */
  | { ok: false; error: "debt_category_conflict" | "debt_category_locked" };

/**
 * Applies the debt rules to a transaction of an on-budget account.
 *
 * - A debt category that the request *names* turns the transaction into a transfer to its account
 *   (also when it was a transfer elsewhere); naming it together with another target is a conflict.
 * - A debt category that was only *kept* is dropped when the request moves the transfer elsewhere
 *   or removes it (the user unlinks the transfer).
 * - A transfer to a debt account takes the debt category; naming another category is refused.
 */
export function resolveDebt(input: DebtInput, links: readonly DebtLink[]): DebtResolution {
  const accountOf = (categoryId: string | null) =>
    links.find((l) => l.categoryId === categoryId)?.accountId ?? null;
  const categoryOf = (accountId: string | null) =>
    links.find((l) => l.accountId === accountId)?.categoryId ?? null;

  let { categoryId, transferAccountId } = input;
  let categoryChanged = input.categoryChanged;

  const linked = categoryId === null ? null : accountOf(categoryId);
  if (linked !== null && transferAccountId !== linked) {
    if (categoryChanged && input.transferChanged) {
      return { ok: false, error: "debt_category_conflict" };
    }
    if (categoryChanged || !input.transferChanged) {
      transferAccountId = linked;
    } else {
      categoryId = null;
      categoryChanged = false;
    }
  }

  const debtCategory = categoryOf(transferAccountId);
  if (debtCategory !== null && categoryId !== debtCategory) {
    if (categoryChanged) return { ok: false, error: "debt_category_locked" };
    categoryId = debtCategory;
  }
  return { ok: true, categoryId, transferAccountId };
}
