/**
 * SQL side of the reports (docs/domain/reports.md): per-month sums, grouped in the database.
 * Spending follows the activity definition of docs/domain/budgeting.md.
 */
import {
  type AccountMonthAmount,
  addMonths,
  type MonthKey,
  type SpendingRow,
} from "@budget-budget/core";
import { and, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Database } from "../db/client.ts";
import { accounts, transactionSplits, transactions } from "../db/schema.ts";
import { hasSplits } from "../transactions/splits.ts";

type Reader = Pick<Database, "select">;

const counterpart = alias(transactions, "counterpart");
const counterpartAccount = alias(accounts, "counterpart_account");

const monthOf = (column: Parameters<typeof sql>[1]) => sql<MonthKey>`to_char(${column}, 'YYYY-MM')`;

/** First day of the month after `to`, the exclusive upper bound of a range. */
const endOf = (to: MonthKey) => `${addMonths(to, 1)}-01`;

/**
 * Signed amounts per category and month of the on-budget accounts (optionally only some):
 * categorized transactions, the lines of splits, and what has no category yet (categoryId null).
 * Transfers between two on-budget accounts are left out; they are neither spending nor income.
 */
export async function categoryActivity(
  db: Reader,
  budgetId: string,
  range: { from: MonthKey; to: MonthKey; accountIds?: readonly string[] | undefined },
): Promise<SpendingRow[]> {
  const month = monthOf(transactions.date);
  const accountScope = and(
    eq(accounts.budgetId, budgetId),
    eq(accounts.onBudget, true),
    range.accountIds?.length ? inArray(accounts.id, [...range.accountIds]) : undefined,
    gte(transactions.date, `${range.from}-01`),
    lt(transactions.date, endOf(range.to)),
  );

  const [plain, lines] = await Promise.all([
    db
      .select({
        categoryId: transactions.categoryId,
        month,
        amount: sql<number>`sum(${transactions.amount})`.mapWith(Number),
      })
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .leftJoin(counterpart, eq(counterpart.id, transactions.transferTransactionId))
      .leftJoin(counterpartAccount, eq(counterpartAccount.id, counterpart.accountId))
      .where(
        and(
          accountScope,
          sql`not ${hasSplits}`,
          // A transfer to a tracking account counts (spending or income, ADR 0012); one between
          // on-budget accounts has no category and doesn't.
          or(isNull(transactions.transferTransactionId), eq(counterpartAccount.onBudget, false)),
        ),
      )
      .groupBy(transactions.categoryId, month),
    db
      .select({
        categoryId: transactionSplits.categoryId,
        month,
        amount: sql<number>`sum(${transactionSplits.amount})`.mapWith(Number),
      })
      .from(transactionSplits)
      .innerJoin(transactions, eq(transactions.id, transactionSplits.transactionId))
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .where(accountScope)
      .groupBy(transactionSplits.categoryId, month),
  ]);
  return [...plain, ...lines];
}

/** Sum of all transactions per account and month up to the end of `to`, in every account. */
export async function accountMonthTotals(
  db: Reader,
  budgetId: string,
  to: MonthKey,
): Promise<AccountMonthAmount[]> {
  const month = monthOf(transactions.date);
  return db
    .select({
      accountId: transactions.accountId,
      month,
      amount: sql<number>`sum(${transactions.amount})`.mapWith(Number),
    })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(and(eq(accounts.budgetId, budgetId), lt(transactions.date, endOf(to))))
    .groupBy(transactions.accountId, month);
}
