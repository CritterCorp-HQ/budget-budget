/**
 * The budget screen's numbers for one month (docs/domain/budgeting.md): aggregates assigned
 * amounts and activity in SQL (grouped, never per category) and hands them to `summarizeMonth`.
 */
import { type MonthKey, summarizeMonth } from "@budget-budget/core";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { accounts, categories, categoryMonths, transactions } from "../db/schema.ts";

type Reader = Pick<Database, "select">;

const monthOf = (column: Parameters<typeof sql>[1]) => sql<MonthKey>`to_char(${column}, 'YYYY-MM')`;

export async function monthSummary(db: Reader, budgetId: string, month: MonthKey) {
  const assignedMonth = monthOf(categoryMonths.month);
  const activityMonth = monthOf(transactions.date);

  const [categoryRows, assignedRows, activityRows, [uncategorized]] = await Promise.all([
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
    // Transfers (between on-budget accounts) carry no category by design: not "to review".
    db
      .select({
        count: sql<number>`count(*)::int`,
        sum: sql<number>`coalesce(sum(${transactions.amount}), 0)`.mapWith(Number),
      })
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .where(
        and(
          eq(accounts.budgetId, budgetId),
          eq(accounts.onBudget, true),
          isNull(transactions.categoryId),
          isNull(transactions.transferTransactionId),
        ),
      ),
  ]);

  const incomeId = categoryRows.find((row) => row.kind === "income")?.id;
  const regularIds = categoryRows.filter((row) => row.kind === "regular").map((row) => row.id);

  const activity = [];
  const income = [];
  for (const row of activityRows) {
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
    ...summarizeMonth({ assigned, activity, income }, month, regularIds),
    /** On-budget transactions without a category (and not a transfer): still to review. */
    uncategorized: { count: uncategorized?.count ?? 0, sum: uncategorized?.sum ?? 0 },
  };
}
