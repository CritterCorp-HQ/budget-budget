/**
 * SQL side of the reports (docs/domain/reports.md): per-month sums, grouped in the database.
 * Spending follows the activity definition of docs/domain/budgeting.md.
 */
import {
  type AccountMonthAmount,
  addMonths,
  type MonthKey,
  type MonthlyAmount,
  type SpendingRow,
} from "@budget-budget/core";
import { and, eq, gte, inArray, isNull, lt, lte, notInArray, or, sql } from "drizzle-orm";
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
  workspaceId: string,
  range: { from: MonthKey; to: MonthKey; accountIds?: readonly string[] | undefined },
): Promise<SpendingRow[]> {
  const month = monthOf(transactions.date);
  const accountScope = and(
    eq(accounts.workspaceId, workspaceId),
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
  workspaceId: string,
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
    .where(and(eq(accounts.workspaceId, workspaceId), lt(transactions.date, endOf(to))))
    .groupBy(transactions.accountId, month);
}

/**
 * Account types left out of the runway unless selected explicitly: money that isn't meant for
 * living costs (docs/domain/reports.md#runway-puffer).
 */
const RUNWAY_EXCLUDED_TYPES = ["savings", "investment", "loan"] as const;

/**
 * Balance changes of the accounts that make up the available money of the runway: per month up to
 * the end of `to`, and the balance as of `today`. The accounts are the selected on-budget ones
 * (tracking accounts never count), by default all except savings, investment and loan accounts.
 * Closed accounts count as long as they hold a balance, which a plain sum gives.
 */
export async function availableMoney(
  db: Reader,
  workspaceId: string,
  { to, today, accountIds }: { to: MonthKey; today: string; accountIds: readonly string[] },
): Promise<{ months: MonthlyAmount[]; today: number }> {
  const scope = and(
    eq(accounts.workspaceId, workspaceId),
    eq(accounts.onBudget, true),
    accountIds.length
      ? inArray(accounts.id, [...accountIds])
      : notInArray(accounts.type, [...RUNWAY_EXCLUDED_TYPES]),
  );
  const month = monthOf(transactions.date);
  const [months, [todayRow]] = await Promise.all([
    db
      .select({ month, amount: sql<number>`sum(${transactions.amount})`.mapWith(Number) })
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .where(and(scope, lt(transactions.date, endOf(to))))
      .groupBy(month),
    db
      .select({ amount: sql<number>`coalesce(sum(${transactions.amount}), 0)`.mapWith(Number) })
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .where(and(scope, lte(transactions.date, today))),
  ]);
  return { months, today: todayRow?.amount ?? 0 };
}

/** The month of the budget's first transaction in any account; null while there is none. */
export async function firstTransactionMonth(
  db: Reader,
  workspaceId: string,
): Promise<MonthKey | null> {
  const [row] = await db
    .select({ month: sql<MonthKey | null>`to_char(min(${transactions.date}), 'YYYY-MM')` })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(eq(accounts.workspaceId, workspaceId));
  return row?.month ?? null;
}
