/**
 * The budget screen's numbers for one month (docs/domain/budgeting.md): aggregates assigned
 * amounts and activity in SQL (grouped, never per category) and hands them to `summarizeMonth`.
 */
import { type MonthKey, summarizeMonth } from "@budget-budget/core";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Database } from "../db/client.ts";
import {
  accounts,
  categories,
  categoryMonths,
  transactionSplits,
  transactions,
} from "../db/schema.ts";
import { withTargets } from "../targets/summary.ts";
import { hasSplits } from "../transactions/splits.ts";

type Reader = Pick<Database, "select">;

const counterpart = alias(transactions, "counterpart");
const counterpartAccount = alias(accounts, "counterpart_account");

const monthOf = (column: Parameters<typeof sql>[1]) => sql<MonthKey>`to_char(${column}, 'YYYY-MM')`;

export async function monthSummary(db: Reader, budgetId: string, month: MonthKey) {
  const assignedMonth = monthOf(categoryMonths.month);
  const activityMonth = monthOf(transactions.date);

  const [
    categoryRows,
    assignedRows,
    activityRows,
    splitRows,
    [uncategorized],
    [uncategorizedSplits],
  ] = await Promise.all([
    db
      .select({ id: categories.id, kind: categories.kind })
      .from(categories)
      .where(eq(categories.budgetId, budgetId)),
    db
      .select({
        categoryId: categoryMonths.categoryId,
        month: assignedMonth,
        amount: categoryMonths.assigned,
      })
      .from(categoryMonths)
      .innerJoin(categories, eq(categories.id, categoryMonths.categoryId))
      .where(eq(categories.budgetId, budgetId)),
    // Tracking accounts (on_budget = false) never take part in the budget.
    db
      .select({
        categoryId: transactions.categoryId,
        month: activityMonth,
        amount: sql<number>`sum(${transactions.amount})`.mapWith(Number),
      })
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .where(
        and(
          eq(accounts.budgetId, budgetId),
          eq(accounts.onBudget, true),
          sql`${transactions.categoryId} is not null`,
        ),
      )
      .groupBy(transactions.categoryId, activityMonth),
    // A split's activity comes from its lines (ADR 0014); the parent has no category.
    db
      .select({
        categoryId: transactionSplits.categoryId,
        month: activityMonth,
        amount: sql<number>`sum(${transactionSplits.amount})`.mapWith(Number),
      })
      .from(transactionSplits)
      .innerJoin(transactions, eq(transactions.id, transactionSplits.transactionId))
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .where(
        and(
          eq(accounts.budgetId, budgetId),
          eq(accounts.onBudget, true),
          sql`${transactionSplits.categoryId} is not null`,
        ),
      )
      .groupBy(transactionSplits.categoryId, activityMonth),
    // Transfer halves between on-budget accounts carry no category by design (ADR 0012); a
    // transfer to a tracking account is spending or income and wants one.
    db
      .select({
        count: sql<number>`count(*)::int`,
        sum: sql<number>`coalesce(sum(${transactions.amount}), 0)`.mapWith(Number),
      })
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .leftJoin(counterpart, eq(counterpart.id, transactions.transferTransactionId))
      .leftJoin(counterpartAccount, eq(counterpartAccount.id, counterpart.accountId))
      .where(
        and(
          eq(accounts.budgetId, budgetId),
          eq(accounts.onBudget, true),
          isNull(transactions.categoryId),
          sql`not ${hasSplits}`,
          or(isNull(transactions.transferTransactionId), eq(counterpartAccount.onBudget, false)),
        ),
      ),
    // Lines of a split without a category: the split counts once, with the sum of those lines.
    db
      .select({
        count: sql<number>`count(distinct ${transactions.id})::int`,
        sum: sql<number>`coalesce(sum(${transactionSplits.amount}), 0)`.mapWith(Number),
      })
      .from(transactionSplits)
      .innerJoin(transactions, eq(transactions.id, transactionSplits.transactionId))
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .where(
        and(
          eq(accounts.budgetId, budgetId),
          eq(accounts.onBudget, true),
          isNull(transactionSplits.categoryId),
        ),
      ),
  ]);

  const incomeId = categoryRows.find((row) => row.kind === "income")?.id;
  const regularIds = categoryRows.filter((row) => row.kind === "regular").map((row) => row.id);

  const activity = [];
  const income = [];
  for (const row of [...activityRows, ...splitRows]) {
    if (row.categoryId === null) continue;
    if (row.categoryId === incomeId) income.push({ month: row.month, amount: row.amount });
    else activity.push({ categoryId: row.categoryId, month: row.month, amount: row.amount });
  }
  const assigned = assignedRows.map((row) => ({
    categoryId: row.categoryId,
    month: row.month,
    amount: row.amount,
  }));

  return {
    ...(await withTargets(
      db,
      budgetId,
      month,
      summarizeMonth({ assigned, activity, income }, month, regularIds),
    )),
    /** On-budget transactions without a category (except transfers between on-budget accounts): still to review. */
    uncategorized: {
      count: (uncategorized?.count ?? 0) + (uncategorizedSplits?.count ?? 0),
      sum: (uncategorized?.sum ?? 0) + (uncategorizedSplits?.sum ?? 0),
    },
  };
}
