/**
 * Transfers between a budget's accounts (docs/adr/0012-transfers.md): two transactions, one per
 * account, pointing at each other via `transfer_transaction_id`.
 *
 * Everything here runs inside the caller's database transaction and throws a
 * {@link TransferRejection} (which makes the caller's transaction roll back) when a request
 * can't be honoured. The routes turn it into a response; other callers (recurring transactions)
 * can catch it.
 */
import {
  addDays,
  findMatch,
  MATCH_WINDOW_DAYS,
  transferCategoryAllowed,
} from "@budget-budget/core";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import {
  accounts,
  categories,
  ignoredImports,
  transactionSplits,
  transactions,
} from "../db/schema.ts";
import { debtCategoryOf } from "./debt.ts";
import type { Tx } from "./payees.ts";
import { hasSplits } from "./splits.ts";

export type TransferFailure =
  | { error: "invalid_reference"; field: "accountId" | "transferAccountId" | "categoryId" }
  | { error: "account_closed" }
  | { error: "same_account" }
  | { error: "category_not_allowed" }
  | { error: "debt_category_conflict" }
  | { error: "debt_category_locked" }
  | { error: "payee_not_allowed" }
  | { error: "transfer_not_allowed" };

export class TransferRejection extends Error {
  readonly failure: TransferFailure;
  readonly status: 400 | 409;
  constructor(failure: TransferFailure) {
    super(failure.error);
    this.failure = failure;
    this.status = failure.error === "account_closed" ? 409 : 400;
  }
}
const reject = (failure: TransferFailure): never => {
  throw new TransferRejection(failure);
};

export interface AccountInfo {
  id: string;
  onBudget: boolean;
  closed: boolean;
}

export async function loadAccount(
  tx: Tx,
  workspaceId: string,
  id: string,
): Promise<AccountInfo | undefined> {
  const [row] = await tx
    .select({ id: accounts.id, onBudget: accounts.onBudget, closedAt: accounts.closedAt })
    .from(accounts)
    .where(and(eq(accounts.workspaceId, workspaceId), eq(accounts.id, id)));
  return row && { id: row.id, onBudget: row.onBudget, closed: row.closedAt !== null };
}

interface Half {
  id: string;
  accountId: string;
  date: string;
  amount: number;
  memo: string | null;
}

/**
 * Pairs `own` (a transaction that is not a transfer half yet) with a transaction in the target
 * account: the one existing candidate with the opposite amount within the match window, or a new
 * uncleared, approved one. Both rows point at each other afterwards; payee is cleared on both and
 * categories are dropped where the category rule doesn't allow them. The on-budget half of a
 * transfer to a debt account (ADR 0020) takes the debt category, whatever it had.
 */
async function pair(tx: Tx, own: Half, ownAccount: AccountInfo, target: AccountInfo) {
  // The debt category of the tracking side goes on the on-budget side (ADR 0020).
  const ownDebt =
    ownAccount.onBudget && !target.onBudget ? await debtCategoryOf(tx, target.id) : null;
  const targetDebt =
    target.onBudget && !ownAccount.onBudget ? await debtCategoryOf(tx, ownAccount.id) : null;
  const candidates = await tx
    .select({ id: transactions.id, date: transactions.date, amount: transactions.amount })
    .from(transactions)
    .where(
      and(
        eq(transactions.accountId, target.id),
        eq(transactions.amount, -own.amount),
        isNull(transactions.transferTransactionId),
        eq(transactions.startingBalance, false),
        // A reconciled transaction is settled; linking would edit it behind the user's back.
        ne(transactions.cleared, "reconciled"),
        // A split has several categories; as a transfer half it would have none (ADR 0014).
        sql`not ${hasSplits}`,
        sql`${transactions.date} between ${addDays(own.date, -MATCH_WINDOW_DAYS)} and ${addDays(own.date, MATCH_WINDOW_DAYS)}`,
      ),
    );
  const matchId = findMatch({ date: own.date, amount: -own.amount }, candidates);

  let counterpartId: string;
  if (matchId !== null) {
    counterpartId = matchId;
    await tx
      .update(transactions)
      .set({
        transferTransactionId: own.id,
        payeeId: null,
        // The user acted on it: no longer waiting for approval (a category may still be missing).
        approved: true,
        updatedAt: new Date(),
        ...(!transferCategoryAllowed(target.onBudget, ownAccount.onBudget) && { categoryId: null }),
        ...(targetDebt && { categoryId: targetDebt }),
      })
      .where(eq(transactions.id, matchId));
  } else {
    const [created] = await tx
      .insert(transactions)
      .values({
        accountId: target.id,
        date: own.date,
        amount: -own.amount,
        memo: own.memo,
        categoryId: targetDebt,
        transferTransactionId: own.id,
      })
      .returning({ id: transactions.id });
    if (!created) throw new Error("transfer counterpart insert returned nothing");
    counterpartId = created.id;
  }
  await tx
    .update(transactions)
    .set({
      transferTransactionId: counterpartId,
      payeeId: null,
      updatedAt: new Date(),
      ...(!transferCategoryAllowed(ownAccount.onBudget, target.onBudget) && { categoryId: null }),
      ...(ownDebt && { categoryId: ownDebt }),
    })
    .where(eq(transactions.id, own.id));
  return { counterpartId, linked: matchId !== null };
}

export async function transferTarget(
  tx: Tx,
  workspaceId: string,
  ownAccountId: string,
  targetAccountId: string,
) {
  if (ownAccountId === targetAccountId) return reject({ error: "same_account" });
  const target = await loadAccount(tx, workspaceId, targetAccountId);
  if (!target) return reject({ error: "invalid_reference", field: "transferAccountId" });
  if (target.closed) return reject({ error: "account_closed" });
  return target;
}

/**
 * The account a rule's transfer action can turn a transaction of `ownAccountId` into, or null
 * when it can't (target missing, closed or the account itself): the rule then leaves the
 * transaction alone instead of failing the import.
 */
export async function ruleTransferTarget(
  tx: Tx,
  workspaceId: string,
  ownAccountId: string,
  targetAccountId: string | null,
): Promise<string | null> {
  if (targetAccountId === null || targetAccountId === ownAccountId) return null;
  const target = await loadAccount(tx, workspaceId, targetAccountId);
  return target && !target.closed ? target.id : null;
}

export interface NewTransfer {
  /** Client-generated id of the half in `accountId` (ADR 0030). */
  id?: string;
  accountId: string;
  targetAccountId: string;
  date: string;
  /** Signed, from the point of view of `accountId`; the other half gets the negation. */
  amount: number;
  /** Only allowed on the on-budget half of a transfer to a tracking account. */
  categoryId?: string | null | undefined;
  memo?: string | null | undefined;
  cleared?: boolean;
  approved?: boolean;
}

/**
 * Creates a transfer (or links an existing transaction of the target account as its other
 * half, see {@link pair}). Returns the id of the half in `accountId` and of the other half.
 */
export async function createTransfer(tx: Tx, workspaceId: string, input: NewTransfer) {
  const account = await loadAccount(tx, workspaceId, input.accountId);
  if (!account) return reject({ error: "invalid_reference", field: "accountId" });
  if (account.closed) return reject({ error: "account_closed" });
  const target = await transferTarget(tx, workspaceId, input.accountId, input.targetAccountId);
  let categoryId = input.categoryId ?? null;
  if (categoryId) {
    const [category] = await tx
      .select({ id: categories.id, debtAccountId: categories.debtAccountId })
      .from(categories)
      .where(and(eq(categories.workspaceId, workspaceId), eq(categories.id, categoryId)));
    if (!category) return reject({ error: "invalid_reference", field: "categoryId" });
    // A debt category belongs to a transfer to its own account only (ADR 0020).
    if (category.debtAccountId && category.debtAccountId !== target.id) {
      return reject({ error: "debt_category_conflict" });
    }
    if (!transferCategoryAllowed(account.onBudget, target.onBudget)) {
      return reject({ error: "category_not_allowed" });
    }
  }
  // A transfer to a debt account always carries its category; this half is never uncategorized.
  if (account.onBudget && !target.onBudget) {
    categoryId = (await debtCategoryOf(tx, target.id)) ?? categoryId;
  }
  const [created] = await tx
    .insert(transactions)
    .values({
      ...(input.id && { id: input.id }),
      accountId: input.accountId,
      date: input.date,
      amount: input.amount,
      categoryId,
      memo: input.memo || null,
      cleared: input.cleared ? "cleared" : "uncleared",
      approved: input.approved ?? true,
    })
    .returning({ id: transactions.id });
  if (!created) throw new Error("transaction insert returned nothing");
  const { counterpartId, linked } = await pair(
    tx,
    {
      id: created.id,
      accountId: input.accountId,
      date: input.date,
      amount: input.amount,
      memo: input.memo || null,
    },
    account,
    target,
  );
  return { id: created.id, counterpartId, linked };
}

/**
 * Turns an existing transaction (not a transfer half) into a transfer to `targetAccountId`.
 * Its payee is dropped, and so is its category if the category rule forbids it.
 */
export async function linkTransfer(
  tx: Tx,
  workspaceId: string,
  transactionId: string,
  targetAccountId: string,
) {
  const [own] = await tx
    .select({
      id: transactions.id,
      accountId: transactions.accountId,
      date: transactions.date,
      amount: transactions.amount,
      memo: transactions.memo,
      startingBalance: transactions.startingBalance,
      transferTransactionId: transactions.transferTransactionId,
    })
    .from(transactions)
    .where(eq(transactions.id, transactionId));
  if (!own) throw new Error(`transaction ${transactionId} vanished`);
  if (own.startingBalance || own.transferTransactionId) {
    return reject({ error: "transfer_not_allowed" });
  }
  const [split] = await tx
    .select({ id: transactionSplits.id })
    .from(transactionSplits)
    .where(eq(transactionSplits.transactionId, transactionId))
    .limit(1);
  if (split) return reject({ error: "transfer_not_allowed" });
  const account = await loadAccount(tx, workspaceId, own.accountId);
  if (!account) throw new Error(`account ${own.accountId} vanished`);
  const target = await transferTarget(tx, workspaceId, own.accountId, targetAccountId);
  return pair(tx, own, account, target);
}

/**
 * Dissolves a transfer: `half` becomes an ordinary transaction. The other half is deleted if it
 * was created by the transfer (no import id), else it stays as an unapproved, unlinked
 * transaction so the user reviews it.
 */
export async function unlinkTransfer(tx: Tx, half: { id: string; transferTransactionId: string }) {
  await tx
    .update(transactions)
    .set({ transferTransactionId: null, updatedAt: new Date() })
    .where(eq(transactions.id, half.id));
  const [other] = await tx
    .select({ id: transactions.id, importId: transactions.importId })
    .from(transactions)
    .where(eq(transactions.id, half.transferTransactionId));
  if (!other) return;
  if (other.importId === null) {
    await tx.delete(transactions).where(eq(transactions.id, other.id));
  } else {
    await tx
      .update(transactions)
      .set({
        transferTransactionId: null,
        approved: false,
        updatedAt: new Date(),
        // Without its transfer the half can't stay in a debt category (ADR 0020).
        categoryId: sql`case when exists (select 1 from ${categories} where ${categories.id} = ${transactions.categoryId} and ${categories.debtAccountId} is not null) then null else ${transactions.categoryId} end`,
      })
      .where(eq(transactions.id, other.id));
  }
}

/**
 * Deletes a transaction, and the other half of a transfer with it. Deleted imports are
 * remembered so the next sync's overlap window doesn't bring them back.
 */
export async function deleteTransaction(
  tx: Tx,
  row: { id: string; transferTransactionId: string | null },
) {
  const ids = row.transferTransactionId ? [row.id, row.transferTransactionId] : [row.id];
  const deleted = await tx
    .delete(transactions)
    .where(inArray(transactions.id, ids))
    .returning({ accountId: transactions.accountId, importId: transactions.importId });
  for (const { accountId, importId } of deleted) {
    if (importId) {
      await tx.insert(ignoredImports).values({ accountId, importId }).onConflictDoNothing();
    }
  }
}
