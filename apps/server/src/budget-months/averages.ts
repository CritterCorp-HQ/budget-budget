/**
 * History averages of a month (docs/domain/budgeting.md#quick-budgeting-by-history): loads the
 * per-month sums (SQL aggregates, shared with the month summary) and hands them to
 * `historyAverages` in `packages/core`.
 */
import { historyAverages, type MonthKey } from "@budget-budget/core";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { accounts, categories, categoryGroups, transactions } from "../db/schema.ts";
import { loadBudgetData } from "./summary.ts";

type Reader = Pick<Database, "select">;

/**
 * Averages per regular category plus what is assigned in `month` right now. The history starts at
 * the budget's first month: the earliest month with a transaction in an on-budget account (any
 * category, also uncategorized) or a non-zero assignment.
 */
export async function loadAverages(db: Reader, workspaceId: string, month: MonthKey) {
  const [{ data, regularIds }, [first]] = await Promise.all([
    loadBudgetData(db, workspaceId),
    db
      .select({ month: sql<MonthKey | null>`to_char(min(${transactions.date}), 'YYYY-MM')` })
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .where(and(eq(accounts.workspaceId, workspaceId), eq(accounts.onBudget, true))),
  ]);
  let firstMonth = first?.month ?? null;
  const assignedNow = new Map<string, number>();
  for (const row of data.assigned) {
    if (row.amount !== 0 && (firstMonth === null || row.month < firstMonth)) {
      firstMonth = row.month;
    }
    if (row.month === month) assignedNow.set(row.categoryId, row.amount);
  }
  const averages = historyAverages({ ...data, firstMonth }, month, regularIds);
  return { averages, assignedNow };
}

/** Regular categories that are not hidden, in a group that is not hidden. */
export async function visibleCategoryIds(db: Reader, workspaceId: string): Promise<string[]> {
  const rows = await db
    .select({ id: categories.id })
    .from(categories)
    .innerJoin(categoryGroups, eq(categoryGroups.id, categories.groupId))
    .where(
      and(
        eq(categories.workspaceId, workspaceId),
        eq(categories.kind, "regular"),
        eq(categories.hidden, false),
        eq(categoryGroups.hidden, false),
      ),
    );
  return rows.map((row) => row.id);
}
