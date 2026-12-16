/**
 * Targets of a month (docs/domain/budgeting.md#targets, ADR 0015): reads the stored definitions,
 * adds what `packages/core/src/targets.ts` computes for them to a month summary. A separate query
 * from the summary aggregation: one for the definitions, one more (only for set-asides over longer
 * periods) for the assignments of the current period.
 */
import {
  assignedWindowStart,
  type CategoryMonth,
  type MonthKey,
  type MonthSummary,
  type SetAsideUnit,
  type TargetDefinition,
  type TargetStatus,
  targetStatus,
} from "@budget-budget/core";
import { eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { categories, categoryMonths, categoryTargets } from "../db/schema.ts";

type Reader = Pick<Database, "select">;

/** The target as the API shows it: the definition plus what it means for the month. */
export type TargetView = TargetDefinition & TargetStatus;

export async function listTargets(
  db: Reader,
  workspaceId: string,
): Promise<Map<string, TargetDefinition>> {
  const rows = await db
    .select({
      categoryId: categoryTargets.categoryId,
      type: categoryTargets.type,
      amount: categoryTargets.amount,
      targetMonth: categoryTargets.targetMonth,
      periodUnit: categoryTargets.periodUnit,
      periodCount: categoryTargets.periodCount,
      dueDate: categoryTargets.dueDate,
    })
    .from(categoryTargets)
    .innerJoin(categories, eq(categories.id, categoryTargets.categoryId))
    .where(eq(categories.workspaceId, workspaceId));
  const targets = new Map<string, TargetDefinition>();
  for (const row of rows) {
    const { amount } = row;
    const count = row.periodCount ?? 1;
    const due = row.dueDate ?? "";
    switch (row.type) {
      case "balance":
        targets.set(row.categoryId, { type: "balance", amount });
        break;
      case "balance_by_date":
        targets.set(row.categoryId, {
          type: "balance_by_date",
          amount,
          month: (row.targetMonth ?? "").slice(0, 7) as MonthKey,
        });
        break;
      case "set_aside":
        targets.set(row.categoryId, {
          type: "set_aside",
          amount,
          unit: (row.periodUnit ?? "months") as SetAsideUnit,
          count,
          due,
        });
        break;
      case "refill":
        targets.set(row.categoryId, {
          type: "refill",
          amount,
          unit:
            row.periodUnit === "weeks" || row.periodUnit === "years" ? row.periodUnit : "months",
          count,
          due,
        });
        break;
    }
  }
  return targets;
}

/** Assigned amounts of the given categories, per month ("YYYY-MM"). */
async function assignedByMonth(db: Reader, categoryIds: string[]) {
  const byCategory = new Map<string, [MonthKey, number][]>();
  if (categoryIds.length === 0) return byCategory;
  const rows = await db
    .select({
      categoryId: categoryMonths.categoryId,
      month: sql<MonthKey>`to_char(${categoryMonths.month}, 'YYYY-MM')`,
      assigned: categoryMonths.assigned,
    })
    .from(categoryMonths)
    .where(inArray(categoryMonths.categoryId, categoryIds));
  for (const row of rows) {
    const list = byCategory.get(row.categoryId) ?? [];
    list.push([row.month, row.assigned]);
    byCategory.set(row.categoryId, list);
  }
  return byCategory;
}

/**
 * Adds `target` (or null) to each category of the summary and `neededTotal` to the month.
 * Categories without a row in the summary (the income category) are not touched.
 */
export async function withTargets(
  db: Reader,
  workspaceId: string,
  month: MonthKey,
  summary: MonthSummary,
) {
  const targets = await listTargets(db, workspaceId);
  const longPeriod = [...targets]
    .filter(([, t]) => assignedWindowStart(t, month) !== null)
    .map(([id]) => id);
  const assigned = await assignedByMonth(db, longPeriod);

  let neededTotal = 0;
  const rows: Record<string, CategoryMonth & { target: TargetView | null }> = {};
  for (const [id, row] of Object.entries(summary.categories)) {
    const definition = targets.get(id);
    let target: TargetView | null = null;
    if (definition) {
      const from = assignedWindowStart(definition, month);
      let since = 0;
      if (from !== null) {
        for (const [m, amount] of assigned.get(id) ?? [])
          if (m > from && m < month) since += amount;
      }
      const status = targetStatus(
        definition,
        {
          available: row.available,
          start: row.available - row.assigned - row.activity,
          assigned: row.assigned,
          activity: row.activity,
          assignedSincePeriodStart: since,
        },
        month,
      );
      neededTotal += status.needed;
      target = { ...definition, ...status };
    }
    rows[id] = { ...row, target };
  }
  return { ...summary, categories: rows, neededTotal };
}
