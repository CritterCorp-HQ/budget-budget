/**
 * Split transactions (docs/adr/0014-split-transactions.md): the lines of a split live in
 * `transaction_splits`; the parent's own category stays null.
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { categories, payees, transactionSplits } from "../db/schema.ts";
import { payeeByName, type Tx } from "./payees.ts";

/** Needs the `transactions` table in the outer query. */
export const hasSplits = sql`exists (select 1 from ${transactionSplits} where ${transactionSplits.transactionId} = "transactions"."id")`;
/** A split with at least one line without a category. Needs the `transactions` table. */
export const hasUncategorizedSplit = sql`exists (select 1 from ${transactionSplits} where ${transactionSplits.transactionId} = "transactions"."id" and ${transactionSplits.categoryId} is null)`;

export interface SplitLineInput {
  amount: number;
  categoryId?: string | null | undefined;
  memo?: string | null | undefined;
  payeeId?: string | null | undefined;
  payeeName?: string | null | undefined;
}

export interface ResolvedSplitLine {
  amount: number;
  categoryId: string | null;
  memo: string | null;
  payeeId: string | null;
}

/** Why the lines of a split are refused: a reference outside the budget, or a debt category. */
export type SplitLineFailure =
  | { error: "invalid_reference"; field: "categoryId" | "payeeId" }
  /** A line in a debt category would have to be a transfer, which lines can't be (ADR 0014, 0020). */
  | { error: "split_not_allowed" };

/**
 * Looks up every category and payee of the lines within the budget (a payee name is matched or
 * created). Returns what is wrong, if anything.
 */
export async function resolveSplitLines(
  tx: Tx,
  workspaceId: string,
  lines: readonly SplitLineInput[],
): Promise<{ ok: true; lines: ResolvedSplitLine[] } | { ok: false; failure: SplitLineFailure }> {
  const categoryIds = [...new Set(lines.flatMap((l) => (l.categoryId ? [l.categoryId] : [])))];
  if (categoryIds.length > 0) {
    const found = await tx
      .select({ id: categories.id, debtAccountId: categories.debtAccountId })
      .from(categories)
      .where(and(eq(categories.workspaceId, workspaceId), inArray(categories.id, categoryIds)));
    if (found.length !== categoryIds.length) {
      return { ok: false, failure: { error: "invalid_reference", field: "categoryId" } };
    }
    if (found.some((c) => c.debtAccountId !== null)) {
      return { ok: false, failure: { error: "split_not_allowed" } };
    }
  }
  const payeeIds = [...new Set(lines.flatMap((l) => (l.payeeId ? [l.payeeId] : [])))];
  if (payeeIds.length > 0) {
    const found = await tx
      .select({ id: payees.id })
      .from(payees)
      .where(and(eq(payees.workspaceId, workspaceId), inArray(payees.id, payeeIds)));
    if (found.length !== payeeIds.length) {
      return { ok: false, failure: { error: "invalid_reference", field: "payeeId" } };
    }
  }
  const resolved: ResolvedSplitLine[] = [];
  for (const line of lines) {
    resolved.push({
      amount: line.amount,
      categoryId: line.categoryId ?? null,
      memo: line.memo || null,
      payeeId: line.payeeName
        ? ((await payeeByName(tx, workspaceId, line.payeeName)) ?? null)
        : (line.payeeId ?? null),
    });
  }
  return { ok: true, lines: resolved };
}

/** Replaces the lines of a transaction (none = it is no split). */
export async function replaceSplits(
  tx: Tx,
  transactionId: string,
  lines: readonly ResolvedSplitLine[],
) {
  await tx.delete(transactionSplits).where(eq(transactionSplits.transactionId, transactionId));
  if (lines.length === 0) return;
  await tx
    .insert(transactionSplits)
    .values(lines.map((line, sortOrder) => ({ ...line, transactionId, sortOrder })));
}

export interface SplitLineRow {
  id: string;
  amount: number;
  categoryId: string | null;
  memo: string;
  payeeId: string | null;
  payeeName: string | null;
}

/** The lines of all given transactions in one query, in order; absent = not a split. */
export async function loadSplits(
  client: Pick<Database, "select">,
  transactionIds: readonly string[],
): Promise<Map<string, SplitLineRow[]>> {
  const byTransaction = new Map<string, SplitLineRow[]>();
  if (transactionIds.length === 0) return byTransaction;
  const rows = await client
    .select({
      transactionId: transactionSplits.transactionId,
      id: transactionSplits.id,
      amount: transactionSplits.amount,
      categoryId: transactionSplits.categoryId,
      memo: transactionSplits.memo,
      payeeId: transactionSplits.payeeId,
      payeeName: payees.name,
    })
    .from(transactionSplits)
    .leftJoin(payees, eq(payees.id, transactionSplits.payeeId))
    .where(inArray(transactionSplits.transactionId, [...transactionIds]))
    .orderBy(asc(transactionSplits.sortOrder), asc(transactionSplits.id));
  for (const { transactionId, memo, ...line } of rows) {
    const lines = byTransaction.get(transactionId) ?? [];
    lines.push({ ...line, memo: memo ?? "" });
    byTransaction.set(transactionId, lines);
  }
  return byTransaction;
}
