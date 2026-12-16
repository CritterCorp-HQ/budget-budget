/**
 * The budget screen's numbers for one month (docs/domain/budgeting.md): aggregates assigned
 * amounts and activity in SQL (grouped, never per category) and hands them to `summarizeMonth`.
 */
import {
  type CategoryAmount,
  categoryActivities,
  type MonthAmount,
  type MonthKey,
  summarizeMonth,
} from "@budget-budget/core";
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
// The payment category of the card account a transaction belongs to (ADR 0016), if enabled.
const paymentCategory = alias(categories, "payment_category");

const monthOf = (column: Parameters<typeof sql>[1]) => sql<MonthKey>`to_char(${column}, 'YYYY-MM')`;

/**
 * The budget's assigned amounts, category activity and income per month, over all months
 * (aggregated in SQL, grouped, never per category). Activity includes the credit card payment
 * mapping (ADR 0016). Shared by the month summary and the history averages.
 */
export async function loadBudgetData(db: Reader, workspaceId: string) {
  const assignedMonth = monthOf(categoryMonths.month);
  const activityMonth = monthOf(transactions.date);

  const [categoryRows, assignedRows, activityRows, splitRows, paymentTransferRows] =
    await Promise.all([
      db
        .select({ id: categories.id, kind: categories.kind })
        .from(categories)
        .where(eq(categories.workspaceId, workspaceId)),
      db
        .select({
          categoryId: categoryMonths.categoryId,
          month: assignedMonth,
          amount: categoryMonths.assigned,
        })
        .from(categoryMonths)
        .innerJoin(categories, eq(categories.id, categoryMonths.categoryId))
        .where(eq(categories.workspaceId, workspaceId)),
      // Tracking accounts (on_budget = false) never take part in the budget.
      db
        .select({
          categoryId: transactions.categoryId,
          paymentCategoryId: paymentCategory.id,
          month: activityMonth,
          amount: sql<number>`sum(${transactions.amount})`.mapWith(Number),
        })
        .from(transactions)
        .innerJoin(accounts, eq(accounts.id, transactions.accountId))
        .leftJoin(paymentCategory, eq(paymentCategory.paymentAccountId, accounts.id))
        .where(
          and(
            eq(accounts.workspaceId, workspaceId),
            eq(accounts.onBudget, true),
            sql`${transactions.categoryId} is not null`,
          ),
        )
        .groupBy(transactions.categoryId, paymentCategory.id, activityMonth),
      // A split's activity comes from its lines (ADR 0014); the parent has no category.
      db
        .select({
          categoryId: transactionSplits.categoryId,
          paymentCategoryId: paymentCategory.id,
          month: activityMonth,
          amount: sql<number>`sum(${transactionSplits.amount})`.mapWith(Number),
        })
        .from(transactionSplits)
        .innerJoin(transactions, eq(transactions.id, transactionSplits.transactionId))
        .innerJoin(accounts, eq(accounts.id, transactions.accountId))
        .leftJoin(paymentCategory, eq(paymentCategory.paymentAccountId, accounts.id))
        .where(
          and(
            eq(accounts.workspaceId, workspaceId),
            eq(accounts.onBudget, true),
            sql`${transactionSplits.categoryId} is not null`,
          ),
        )
        .groupBy(transactionSplits.categoryId, paymentCategory.id, activityMonth),
      // Payments to and from a card with a payment category: transfer halves in the card account
      // whose other half is on budget (ADR 0012, ADR 0016).
      db
        .select({
          paymentCategoryId: paymentCategory.id,
          month: activityMonth,
          amount: sql<number>`sum(${transactions.amount})`.mapWith(Number),
        })
        .from(transactions)
        .innerJoin(accounts, eq(accounts.id, transactions.accountId))
        .innerJoin(paymentCategory, eq(paymentCategory.paymentAccountId, accounts.id))
        .innerJoin(counterpart, eq(counterpart.id, transactions.transferTransactionId))
        .innerJoin(counterpartAccount, eq(counterpartAccount.id, counterpart.accountId))
        .where(
          and(
            eq(accounts.workspaceId, workspaceId),
            eq(accounts.onBudget, true),
            eq(counterpartAccount.onBudget, true),
            isNull(transactions.categoryId),
          ),
        )
        .groupBy(paymentCategory.id, activityMonth),
    ]);

  const incomeId = categoryRows.find((row) => row.kind === "income")?.id;
  const regularIds = categoryRows.filter((row) => row.kind === "regular").map((row) => row.id);

  // Sums are linear, so the groups can be mapped instead of every transaction (ADR 0016).
  const activity: CategoryAmount[] = [];
  const income: MonthAmount[] = [];
  const groups = [
    ...activityRows.map((row) => ({ ...row, onBudgetTransfer: false })),
    ...splitRows.map((row) => ({ ...row, onBudgetTransfer: false })),
    ...paymentTransferRows.map((row) => ({ ...row, categoryId: null, onBudgetTransfer: true })),
  ];
  for (const { month: m, ...row } of groups) {
    for (const effect of categoryActivities({
      amount: row.amount,
      categoryId: row.categoryId,
      isIncome: row.categoryId !== null && row.categoryId === incomeId,
      paymentCategoryId: row.paymentCategoryId,
      onBudgetTransfer: row.onBudgetTransfer,
    })) {
      if (effect.categoryId === incomeId) income.push({ month: m, amount: effect.amount });
      else activity.push({ categoryId: effect.categoryId, month: m, amount: effect.amount });
    }
  }
  const assigned: CategoryAmount[] = assignedRows.map((row) => ({
    categoryId: row.categoryId,
    month: row.month,
    amount: row.amount,
  }));

  return { data: { assigned, activity, income }, regularIds };
}

export async function monthSummary(db: Reader, workspaceId: string, month: MonthKey) {
  const [{ data, regularIds }, [uncategorized], [uncategorizedSplits]] = await Promise.all([
    loadBudgetData(db, workspaceId),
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
          eq(accounts.workspaceId, workspaceId),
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
          eq(accounts.workspaceId, workspaceId),
          eq(accounts.onBudget, true),
          isNull(transactionSplits.categoryId),
        ),
      ),
  ]);

  return {
    ...(await withTargets(db, workspaceId, month, summarizeMonth(data, month, regularIds))),
    /** On-budget transactions without a category (except transfers between on-budget accounts): still to review. */
    uncategorized: {
      count: (uncategorized?.count ?? 0) + (uncategorizedSplits?.count ?? 0),
      sum: (uncategorized?.sum ?? 0) + (uncategorizedSplits?.sum ?? 0),
    },
  };
}
