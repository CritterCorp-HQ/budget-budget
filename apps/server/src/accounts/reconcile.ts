/**
 * Reconciliation (docs/domain/data-model.md#accounts): the user confirms that the cleared balance
 * matches the bank, and every cleared transaction of the account becomes `reconciled`.
 */
import { and, eq, sql } from "drizzle-orm";
import { accounts, categories, reconciliations, transactions } from "../db/schema.ts";
import { localToday } from "../lib/clock.ts";
import type { Tx } from "../transactions/payees.ts";

/**
 * Books `amount` as a cleared, approved transaction dated today: income category (money to
 * assign, like a starting balance) in an on-budget account, uncategorized in a tracking account.
 */
export async function bookAdjustment(
  tx: Tx,
  input: {
    workspaceId: string;
    accountId: string;
    onBudget: boolean;
    amount: number;
    memo: string;
  },
) {
  const [income] = input.onBudget
    ? await tx
        .select({ id: categories.id })
        .from(categories)
        .where(and(eq(categories.workspaceId, input.workspaceId), eq(categories.kind, "income")))
    : [];
  const [created] = await tx
    .insert(transactions)
    .values({
      accountId: input.accountId,
      date: localToday(),
      amount: input.amount,
      categoryId: income?.id ?? null,
      memo: input.memo,
      cleared: "cleared",
      approved: true,
    })
    .returning({ id: transactions.id });
  if (!created) throw new Error("adjustment insert returned nothing");
  return created.id;
}

/**
 * Sum of cleared and reconciled transactions, and of the bank's pending entries (imported as
 * uncleared); the caller holds the account lock.
 */
async function balancesOf(tx: Tx, accountId: string) {
  const [row] = await tx
    .select({
      cleared:
        sql<number>`coalesce(sum(${transactions.amount}) filter (where ${transactions.cleared} <> 'uncleared'), 0)`.mapWith(
          Number,
        ),
      pending:
        sql<number>`coalesce(sum(${transactions.amount}) filter (where ${transactions.pending} and ${transactions.cleared} = 'uncleared'), 0)`.mapWith(
          Number,
        ),
    })
    .from(transactions)
    .where(eq(transactions.accountId, accountId));
  return { cleared: row?.cleared ?? 0, pending: row?.pending ?? 0 };
}

export type ReconcileResult =
  | {
      ok: true;
      reconciled: number;
      adjustmentId: string | null;
      reconciledAt: string;
      balance: number;
    }
  | { ok: false; clearedBalance: number; difference: number };

/**
 * Reconciles the account to `balance`. Without `adjust`, a cleared balance that differs is
 * reported back; with it, the difference is booked first. Every cleared transaction counts,
 * future-dated ones too: they are part of the cleared balance the user just confirmed.
 *
 * `balance` is what the bank shows, which includes its pending entries; those are imported as
 * uncleared, so they are added to the cleared balance for the comparison and taken off again for
 * the recorded (cleared) balance.
 */
export async function reconcileAccount(
  tx: Tx,
  input: {
    workspaceId: string;
    accountId: string;
    onBudget: boolean;
    balance: number;
    adjust: boolean;
    memo: string;
  },
): Promise<ReconcileResult> {
  // Lock the account row so two clicks can't reconcile (or adjust) twice.
  await tx.execute(
    sql`select 1 from ${accounts} where ${accounts.id} = ${input.accountId} for update`,
  );
  const { cleared, pending } = await balancesOf(tx, input.accountId);
  const difference = input.balance - (cleared + pending);
  if (difference !== 0 && !input.adjust) return { ok: false, clearedBalance: cleared, difference };
  const adjustmentId =
    difference === 0
      ? null
      : await bookAdjustment(tx, {
          workspaceId: input.workspaceId,
          accountId: input.accountId,
          onBudget: input.onBudget,
          amount: difference,
          memo: input.memo,
        });
  const done = await tx
    .update(transactions)
    .set({ cleared: "reconciled", updatedAt: new Date() })
    .where(and(eq(transactions.accountId, input.accountId), eq(transactions.cleared, "cleared")))
    .returning({ id: transactions.id });
  const [row] = await tx
    .insert(reconciliations)
    .values({
      accountId: input.accountId,
      balance: input.balance - pending,
      reconciledCount: done.length,
    })
    .returning({ reconciledAt: reconciliations.reconciledAt });
  if (!row) throw new Error("reconciliation insert returned nothing");
  return {
    ok: true,
    reconciled: done.length,
    adjustmentId,
    reconciledAt: row.reconciledAt.toISOString(),
    balance: input.balance - pending,
  };
}
