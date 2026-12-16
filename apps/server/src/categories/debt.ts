/**
 * Linking a category to a tracking account, or removing the link (ADR 0020). Linking brings the
 * existing data in line with the rules the link implies, in the caller's database transaction.
 */
import { and, asc, eq, sql } from "drizzle-orm";
import { accounts, categories, transactionSplits, transactions } from "../db/schema.ts";
import type { Tx } from "../transactions/payees.ts";
import { linkTransfer } from "../transactions/transfers.ts";

export type EnableDebtFailure =
  | "category_not_found"
  | "payment_category"
  | "account_not_found"
  | "not_a_tracking_account"
  | "account_closed"
  | "account_already_linked"
  | "split_lines";

export interface EnableDebtResult {
  /** Transactions of the category that were not transfers: now transfers to the account. */
  converted: number;
  /** Transfer halves that only got the category, or lost it (a transfer elsewhere). */
  adjusted: number;
}

/**
 * Links the regular category to the tracking account `accountId` and makes what exists conform:
 *
 * - transactions in the category that are not transfers become transfers to the account
 *   (an opposite transaction in the account is linked, else a counterpart is created, ADR 0012);
 * - transfers of on-budget accounts to the account get the category;
 * - transfers to another account lose the category (they show up in the review);
 * - scheduled transactions follow the same rules.
 *
 * Refused while split lines use the category: a line can't be a transfer (ADR 0014).
 */
export async function enableDebtCategory(
  tx: Tx,
  workspaceId: string,
  categoryId: string,
  accountId: string,
): Promise<{ ok: true; result: EnableDebtResult } | { ok: false; error: EnableDebtFailure }> {
  const [category] = await tx
    .select({
      id: categories.id,
      paymentAccountId: categories.paymentAccountId,
    })
    .from(categories)
    .where(
      and(
        eq(categories.id, categoryId),
        eq(categories.workspaceId, workspaceId),
        eq(categories.kind, "regular"),
      ),
    );
  if (!category) return { ok: false, error: "category_not_found" };
  if (category.paymentAccountId) return { ok: false, error: "payment_category" };

  const [account] = await tx
    .select({ onBudget: accounts.onBudget, closedAt: accounts.closedAt })
    .from(accounts)
    .where(and(eq(accounts.id, accountId), eq(accounts.workspaceId, workspaceId)));
  if (!account) return { ok: false, error: "account_not_found" };
  if (account.onBudget) return { ok: false, error: "not_a_tracking_account" };
  if (account.closedAt) return { ok: false, error: "account_closed" };

  const [taken] = await tx
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.debtAccountId, accountId), sql`${categories.id} <> ${categoryId}`));
  if (taken) return { ok: false, error: "account_already_linked" };

  const [line] = await tx
    .select({ id: transactionSplits.id })
    .from(transactionSplits)
    .where(eq(transactionSplits.categoryId, categoryId))
    .limit(1);
  if (line) return { ok: false, error: "split_lines" };

  await tx
    .update(categories)
    .set({ debtAccountId: accountId })
    .where(eq(categories.id, categoryId));

  // Only on-budget accounts of this budget are touched: an account that was switched to
  // tracking may still hold categorized history, and the loan itself must not link to itself.
  const onBudget = sql`(select ${accounts.id} from ${accounts} where ${accounts.onBudget} and ${accounts.workspaceId} = ${workspaceId})`;

  // Transactions in the category that are not transfers (oldest first, so the result doesn't
  // depend on the order they come out of the database).
  const loose = await tx
    .select({ id: transactions.id })
    .from(transactions)
    .where(
      and(
        eq(transactions.categoryId, categoryId),
        sql`${transactions.transferTransactionId} is null`,
        sql`${transactions.accountId} in ${onBudget}`,
        eq(transactions.startingBalance, false),
      ),
    )
    .orderBy(asc(transactions.date), asc(transactions.createdAt), asc(transactions.id));
  for (const row of loose) await linkTransfer(tx, workspaceId, row.id, accountId);

  // Transfers of on-budget accounts to the account all carry the category.
  const half = sql`(select ${transactions.id} from ${transactions} where ${transactions.accountId} = ${accountId})`;
  const recategorized = await tx
    .update(transactions)
    .set({ categoryId, updatedAt: new Date() })
    .where(
      and(
        sql`${transactions.transferTransactionId} in ${half}`,
        sql`${transactions.accountId} in ${onBudget}`,
        sql`${transactions.categoryId} is distinct from ${categoryId}`,
      ),
    )
    .returning({ id: transactions.id });
  // A transfer elsewhere can't be in the category.
  const cleared = await tx
    .update(transactions)
    .set({ categoryId: null, updatedAt: new Date() })
    .where(
      and(
        eq(transactions.categoryId, categoryId),
        sql`${transactions.accountId} in ${onBudget}`,
        sql`${transactions.transferTransactionId} is not null`,
        sql`${transactions.transferTransactionId} not in ${half}`,
      ),
    )
    .returning({ id: transactions.id });

  await tx.execute(sql`
    update scheduled_transactions set transfer_account_id = ${accountId}, payee_id = null
    where workspace_id = ${workspaceId} and category_id = ${categoryId} and transfer_account_id is null
      and account_id in ${onBudget}`);
  await tx.execute(sql`
    update scheduled_transactions set category_id = ${categoryId}
    where workspace_id = ${workspaceId} and transfer_account_id = ${accountId}
      and category_id is distinct from ${categoryId} and account_id in ${onBudget}`);
  await tx.execute(sql`
    update scheduled_transactions set category_id = null
    where workspace_id = ${workspaceId} and category_id = ${categoryId}
      and transfer_account_id is not null and transfer_account_id <> ${accountId}`);

  return {
    ok: true,
    result: { converted: loose.length, adjusted: recategorized.length + cleared.length },
  };
}

/** Removes the link; existing transfers keep the category, which is an ordinary one from now on. */
export async function disableDebtCategory(tx: Tx, categoryId: string): Promise<void> {
  await tx.update(categories).set({ debtAccountId: null }).where(eq(categories.id, categoryId));
}
