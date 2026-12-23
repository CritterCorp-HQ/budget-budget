/**
 * Writes an import plan (mapping.ts) as a new budget, in one database transaction, in batches
 * (a budget can have tens of thousands of transactions), and checks the result against YNAB's
 * numbers. On any error, or for a dry run, the transaction is rolled back and nothing is left.
 */
import type { MonthKey } from "@budget-budget/core";
import { eq, sql } from "drizzle-orm";
import { monthSummary } from "../budget-months/summary.ts";
import { defaultRegion } from "../budget-settings/routes.ts";
import type { Database } from "../db/client.ts";
import {
  accounts,
  budgetSettings,
  categories,
  categoryGroups,
  categoryMonths,
  categoryTargets,
  payees,
  scheduledTransactions,
  transactionSplits,
  transactions,
  workspaceMembers,
  workspaces,
} from "../db/schema.ts";
import { INCOME_CATEGORY_NAME } from "../workspaces/create.ts";
import {
  type ImportCounts,
  type ImportPlan,
  type ItemCode,
  type ItemLevel,
  YnabMappingError,
} from "./mapping.ts";

const BATCH_ROWS = 1000;
const EXAMPLES_PER_CODE = 15;

export interface ReportItemGroup {
  code: ItemCode;
  level: ItemLevel;
  count: number;
  /** The first few things it is about. */
  examples: { subject: string; detail?: string | undefined }[];
}

export interface ImportReport {
  budgetName: string;
  currency: string;
  counts: ImportCounts;
  /** Things that were not imported or not imported 1:1, grouped by kind. */
  items: ReportItemGroup[];
  /** Per account; the import fails unless every one matches, so `match` is always true. */
  balances: { account: string; ours: number; ynab: number; match: boolean }[];
  /** The month the available amounts were compared in (`YYYY-MM`), if YNAB has data for it. */
  month: string | null;
  /** Categories whose available amount differs from YNAB's (ADR 0010, ADR 0016). */
  availableDifferences: { category: string; group: string; ours: number; ynab: number }[];
  availableCompared: number;
  readyToAssign: { ours: number; ynab: number } | null;
}

/** Thrown inside the transaction of a dry run to roll it back. */
class DryRunDone extends Error {
  readonly report: ImportReport;

  constructor(report: ImportReport) {
    super("dry run");
    this.report = report;
  }
}

function* batches<T>(rows: readonly T[], size = BATCH_ROWS): Generator<T[]> {
  for (let i = 0; i < rows.length; i += size) yield rows.slice(i, i + size);
}

function groupItems(plan: ImportPlan): ReportItemGroup[] {
  const groups = new Map<ItemCode, ReportItemGroup>();
  for (const item of plan.items) {
    let group = groups.get(item.code);
    if (!group) {
      group = { code: item.code, level: item.level, count: 0, examples: [] };
      groups.set(item.code, group);
    }
    group.count++;
    if (group.examples.length < EXAMPLES_PER_CODE) {
      group.examples.push({ subject: item.subject, detail: item.detail });
    }
  }
  return [...groups.values()];
}

export async function writeImport(
  db: Database,
  { userId, plan, dryRun }: { userId: string; plan: ImportPlan; dryRun: boolean },
): Promise<{ workspaceId: string | null; report: ImportReport }> {
  try {
    const result = await db.transaction(async (tx) => {
      const [workspace] = await tx
        .insert(workspaces)
        .values({ name: plan.budget.name })
        .returning({ id: workspaces.id });
      if (!workspace) throw new Error("workspace insert returned no row");
      const workspaceId = workspace.id;
      await tx.insert(budgetSettings).values({
        workspaceId,
        currency: plan.budget.currency,
        inflationRegion: defaultRegion(plan.budget.currency),
      });
      await tx.insert(workspaceMembers).values({ workspaceId, userId, role: "owner" });
      await tx.insert(categories).values({
        id: plan.budget.incomeCategoryId,
        workspaceId,
        kind: "income",
        name: INCOME_CATEGORY_NAME,
      });

      for (const rows of batches(plan.accounts)) {
        await tx.insert(accounts).values(
          rows.map((a) => ({
            id: a.id,
            workspaceId,
            name: a.name,
            type: a.type,
            onBudget: a.onBudget,
            currency: plan.budget.currency,
            sortOrder: a.sortOrder,
            closedAt: a.closed ? new Date() : null,
          })),
        );
      }
      for (const rows of batches(plan.groups)) {
        await tx.insert(categoryGroups).values(rows.map((g) => ({ ...g, workspaceId })));
      }
      for (const rows of batches(plan.categories)) {
        await tx
          .insert(categories)
          .values(rows.map((c) => ({ ...c, workspaceId, kind: "regular" as const })));
      }
      for (const rows of batches(plan.payees)) {
        await tx.insert(payees).values(rows.map((p) => ({ ...p, workspaceId })));
      }
      for (const rows of batches(plan.assignments)) {
        await tx
          .insert(categoryMonths)
          .values(
            rows.map((a) => ({ categoryId: a.categoryId, month: a.month, assigned: a.assigned })),
          );
      }

      // Both halves of a transfer go into one statement: their foreign keys point at each other.
      const byId = new Map(plan.transactions.map((t) => [t.id, t]));
      const emitted = new Set<string>();
      const units: (typeof plan.transactions)[] = [];
      for (const t of plan.transactions) {
        if (emitted.has(t.id)) continue;
        emitted.add(t.id);
        const partner = t.transferTransactionId ? byId.get(t.transferTransactionId) : undefined;
        if (partner && !emitted.has(partner.id)) {
          emitted.add(partner.id);
          units.push([t, partner]);
        } else {
          units.push([t]);
        }
      }
      let pending: typeof plan.transactions = [];
      const flush = async () => {
        if (pending.length === 0) return;
        await tx.insert(transactions).values(
          pending.map((t) => ({
            id: t.id,
            accountId: t.accountId,
            date: t.date,
            amount: t.amount,
            payeeId: t.payeeId,
            categoryId: t.categoryId,
            memo: t.memo,
            cleared: t.cleared,
            approved: t.approved,
            startingBalance: t.startingBalance,
            transferTransactionId: t.transferTransactionId,
          })),
        );
        pending = [];
      };
      for (const unit of units) {
        pending.push(...unit);
        if (pending.length >= BATCH_ROWS) await flush();
      }
      await flush();

      const lines = plan.transactions.flatMap((t) =>
        t.splits.map((line) => ({ transactionId: t.id, ...line })),
      );
      for (const rows of batches(lines)) await tx.insert(transactionSplits).values(rows);

      for (const rows of batches(plan.schedules)) {
        await tx.insert(scheduledTransactions).values(rows.map((s) => ({ ...s, workspaceId })));
      }
      for (const rows of batches(plan.targets)) {
        await tx.insert(categoryTargets).values(
          rows.map((t) => ({
            categoryId: t.categoryId,
            type: t.type,
            amount: t.amount,
            targetMonth: t.type === "balance_by_date" ? `${t.month}-01` : null,
            periodUnit: t.type === "set_aside" || t.type === "refill" ? t.unit : null,
            periodCount: t.type === "set_aside" || t.type === "refill" ? t.count : null,
            dueDate: t.type === "set_aside" || t.type === "refill" ? t.due : null,
          })),
        );
      }

      // Balances must be YNAB's, to the cent.
      const sums = await tx
        .select({
          accountId: transactions.accountId,
          sum: sql<number>`sum(${transactions.amount})`.mapWith(Number),
        })
        .from(transactions)
        .innerJoin(accounts, eq(accounts.id, transactions.accountId))
        .where(eq(accounts.workspaceId, workspaceId))
        .groupBy(transactions.accountId);
      const ours = new Map(sums.map((s) => [s.accountId, s.sum]));
      const balances = plan.expected.accountBalances.map((a) => ({
        account: a.name,
        ours: ours.get(a.accountId) ?? 0,
        ynab: a.balance,
        match: (ours.get(a.accountId) ?? 0) === a.balance,
      }));
      const wrong = balances.filter((b) => !b.match);
      if (wrong.length > 0) {
        throw new YnabMappingError(
          "balance_mismatch",
          `Balances differ from YNAB: ${wrong.map((b) => b.account).join(", ")}`,
        );
      }

      // What the budget screen shows for the current month, against YNAB's numbers.
      let availableDifferences: ImportReport["availableDifferences"] = [];
      let readyToAssign: ImportReport["readyToAssign"] = null;
      if (plan.expected.month) {
        const summary = await monthSummary(tx, workspaceId, plan.expected.month as MonthKey);
        availableDifferences = plan.expected.available.flatMap((c) => {
          const mine = summary.categories[c.categoryId]?.available ?? 0;
          return mine === c.available
            ? []
            : [{ category: c.name, group: c.groupName, ours: mine, ynab: c.available }];
        });
        if (plan.expected.readyToAssign !== null) {
          readyToAssign = { ours: summary.readyToAssign, ynab: plan.expected.readyToAssign };
        }
      }

      const report: ImportReport = {
        budgetName: plan.budget.name,
        currency: plan.budget.currency,
        counts: plan.counts,
        items: groupItems(plan),
        balances,
        month: plan.expected.month,
        availableDifferences,
        availableCompared: plan.expected.available.length,
        readyToAssign,
      };
      if (dryRun) throw new DryRunDone(report);
      return { workspaceId, report };
    });
    return result;
  } catch (error) {
    if (error instanceof DryRunDone) return { workspaceId: null, report: error.report };
    throw error;
  }
}
