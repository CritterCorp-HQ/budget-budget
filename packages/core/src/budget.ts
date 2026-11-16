/**
 * Zero-based envelope budgeting (docs/domain/budgeting.md, ADR 0010).
 *
 * Works on per-month sums, not on single transactions: the server aggregates
 * them in SQL. Rules:
 * - available(c, m) is the running sum of assigned + activity up to m;
 *   negative balances roll over unchanged.
 * - ready to assign(m) = income up to m − everything assigned, in any month.
 */
import { assertMinorUnits, type MinorUnits } from "./money.ts";
import type { MonthKey } from "./month.ts";

export interface MonthAmount {
  month: MonthKey;
  amount: MinorUnits;
}

export interface CategoryAmount extends MonthAmount {
  categoryId: string;
}

export interface BudgetData {
  /** Assigned per category and month (`category_months`). */
  assigned: readonly CategoryAmount[];
  /** Categorized transactions in on-budget accounts, summed per category and month. */
  activity: readonly CategoryAmount[];
  /** Income in on-budget accounts, summed per month. */
  income: readonly MonthAmount[];
}

export interface CategoryMonth {
  assigned: MinorUnits;
  activity: MinorUnits;
  /** Balance at the end of the month, including everything before it. */
  available: MinorUnits;
}

export interface MonthSummary {
  month: MonthKey;
  categories: Record<string, CategoryMonth>;
  /** Income dated in this month. */
  income: MinorUnits;
  /** Totals over all categories for this month. */
  assigned: MinorUnits;
  activity: MinorUnits;
  available: MinorUnits;
  /** Sum of negative available amounts (≤ 0): what still has to be covered. */
  overspent: MinorUnits;
  /** Can be negative when more was assigned than received so far. */
  readyToAssign: MinorUnits;
}

const ZERO: CategoryMonth = { assigned: 0, activity: 0, available: 0 };

/**
 * Computes the budget screen for one month. `categoryIds` adds categories
 * without any data yet, so every visible category gets a row.
 */
export function summarizeMonth(
  data: BudgetData,
  month: MonthKey,
  categoryIds: Iterable<string> = [],
): MonthSummary {
  const categories: Record<string, CategoryMonth> = {};
  const row = (categoryId: string): CategoryMonth => {
    categories[categoryId] ??= { ...ZERO };
    return categories[categoryId];
  };
  for (const categoryId of categoryIds) {
    row(categoryId);
  }

  let totalAssigned = 0;
  for (const { categoryId, month: m, amount } of data.assigned) {
    totalAssigned += amount;
    const r = row(categoryId);
    if (m > month) {
      continue;
    }
    r.available += amount;
    if (m === month) {
      r.assigned += amount;
    }
  }
  for (const { categoryId, month: m, amount } of data.activity) {
    const r = row(categoryId);
    if (m > month) {
      continue;
    }
    r.available += amount;
    if (m === month) {
      r.activity += amount;
    }
  }

  let incomeSoFar = 0;
  let income = 0;
  for (const { month: m, amount } of data.income) {
    if (m <= month) {
      incomeSoFar += amount;
    }
    if (m === month) {
      income += amount;
    }
  }

  const summary: MonthSummary = {
    month,
    categories,
    income,
    assigned: 0,
    activity: 0,
    available: 0,
    overspent: 0,
    readyToAssign: incomeSoFar - totalAssigned,
  };
  for (const r of Object.values(categories)) {
    summary.assigned += r.assigned;
    summary.activity += r.activity;
    summary.available += r.available;
    if (r.available < 0) {
      summary.overspent += r.available;
    }
  }
  for (const amount of [
    summary.income,
    summary.assigned,
    summary.activity,
    summary.available,
    summary.readyToAssign,
  ]) {
    assertMinorUnits(amount);
  }
  return summary;
}

/**
 * One group of transactions (or split lines) with the same category in the same account and month.
 * Sums are linear, so mapping sums gives the same result as mapping every row.
 */
export interface ActivityLine {
  amount: MinorUnits;
  /** Null = uncategorized. */
  categoryId: string | null;
  /** Whether `categoryId` is the budget's income category. */
  isIncome: boolean;
  /** The payment category of the card account this belongs to; null for every other account. */
  paymentCategoryId: string | null;
  /** A transfer half without a category, whose other half is in an on-budget account (ADR 0012). */
  onBudgetTransfer?: boolean;
}

/**
 * The category activities one line causes (ADR 0016). Without a payment category that is the
 * line's own category. For a card with one, spending moves from its category into the payment
 * category: the category keeps its activity, the payment category gets the negation. Paying the
 * card (transfer from an on-budget account) reduces the payment category by the payment.
 * Income and uncategorized lines never touch it.
 */
export function categoryActivities(
  line: ActivityLine,
): { categoryId: string; amount: MinorUnits }[] {
  const { amount, categoryId, isIncome, paymentCategoryId } = line;
  if (line.onBudgetTransfer) {
    return paymentCategoryId === null || amount === 0
      ? []
      : [{ categoryId: paymentCategoryId, amount: -amount }];
  }
  if (categoryId === null) return [];
  const own = { categoryId, amount };
  if (paymentCategoryId === null || isIncome || categoryId === paymentCategoryId || amount === 0) {
    return [own];
  }
  return [own, { categoryId: paymentCategoryId, amount: -amount }];
}
