/**
 * `/api/workspaces/:workspaceId/reports/*`: spending, income vs. expense, net worth and runway over a
 * month range (docs/domain/reports.md). Read-only: viewer.
 */
import {
  addMonths,
  incomeExpenseReport,
  isMonthKey,
  MAX_REPORT_MONTHS,
  type MonthKey,
  monthCount,
  monthRange,
  netWorthSeries,
  runwayReport,
  spendingReport,
} from "@budget-budget/core";
import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { authMiddleware, SessionEnv } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import { accounts, categories, categoryGroups } from "../db/schema.ts";
import { localToday, type Today } from "../lib/clock.ts";
import { isUuid } from "../lib/uuid.ts";
import { queryParams } from "../lib/validate.ts";
import {
  accountMonthTotals,
  availableMoney,
  categoryActivity,
  firstTransactionMonth,
} from "./aggregate.ts";

const month = z.string().refine(isMonthKey, "not a month (YYYY-MM)");
/** `a,b,c`; empty or absent = no filter. */
const idList = z
  .string()
  .optional()
  .transform((value) => (value ? value.split(",") : []))
  .pipe(z.array(z.string().refine(isUuid, "not an id")).max(500));

const spendingQuery = z.object({ from: month, to: month, accountIds: idList, categoryIds: idList });
const incomeExpenseQuery = z.object({ from: month, to: month, accountIds: idList });
const netWorthQuery = z.object({ from: month, to: month });
const runwayQuery = z.object({ from: month, to: month, accountIds: idList });

/** From ≤ to and at most ten years. */
const validRange = (q: { from: string; to: string }) =>
  q.from <= q.to && monthCount(q.from as MonthKey, q.to as MonthKey) <= MAX_REPORT_MONTHS;

export function reportRoutes({
  db,
  mw: { requireAccess, requireWorkspaceRole },
  today = localToday,
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
  today?: Today | undefined;
}) {
  const invalidRange = { error: "invalid_range" as const };
  const invalidReference = { error: "invalid_reference" as const };

  /** True if every id is an account (or regular category) of the budget. */
  async function owns(
    kind: "accounts" | "categories",
    workspaceId: string,
    ids: readonly string[],
  ): Promise<boolean> {
    if (ids.length === 0) return true;
    const unique = [...new Set(ids)];
    const rows =
      kind === "accounts"
        ? await db
            .select({ id: accounts.id })
            .from(accounts)
            .where(and(eq(accounts.workspaceId, workspaceId), inArray(accounts.id, unique)))
        : await db
            .select({ id: categories.id })
            .from(categories)
            .where(
              and(
                eq(categories.workspaceId, workspaceId),
                eq(categories.kind, "regular"),
                inArray(categories.id, unique),
              ),
            );
    return rows.length === unique.length;
  }

  return new Hono<SessionEnv>()
    .use("*", requireAccess)
    .get(
      "/:workspaceId/reports/spending",
      requireWorkspaceRole("viewer"),
      queryParams(spendingQuery),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const q = c.req.valid("query");
        if (!validRange(q)) return c.json(invalidRange, 400);
        if (!(await owns("accounts", workspaceId, q.accountIds)))
          return c.json(invalidReference, 400);
        if (!(await owns("categories", workspaceId, q.categoryIds)))
          return c.json(invalidReference, 400);
        const from = q.from as MonthKey;
        const to = q.to as MonthKey;

        const [activity, categoryRows] = await Promise.all([
          categoryActivity(db, workspaceId, { from, to, accountIds: q.accountIds }),
          db
            .select({
              id: categories.id,
              name: categories.name,
              icon: categories.icon,
              kind: categories.kind,
              groupId: categoryGroups.id,
              groupName: categoryGroups.name,
            })
            .from(categories)
            .leftJoin(categoryGroups, eq(categoryGroups.id, categories.groupId))
            .where(eq(categories.workspaceId, workspaceId)),
        ]);
        const byId = new Map(categoryRows.map((row) => [row.id, row]));
        const wanted = q.categoryIds.length ? new Set(q.categoryIds) : null;
        // Spending = regular categories and what has none yet; income is not spending. A category
        // filter leaves out the uncategorized rows.
        const rows = activity.filter((row) => {
          if (row.categoryId === null) return wanted === null;
          if (byId.get(row.categoryId)?.kind !== "regular") return false;
          return wanted === null || wanted.has(row.categoryId);
        });
        const report = spendingReport(monthRange(from, to), rows);
        return c.json({
          from,
          to,
          ...report,
          categories: report.categories.map((series) => {
            const category = series.categoryId ? byId.get(series.categoryId) : undefined;
            return {
              ...series,
              name: category?.name ?? null,
              icon: category?.icon ?? null,
              groupId: category?.groupId ?? null,
              groupName: category?.groupName ?? null,
            };
          }),
        });
      },
    )
    .get(
      "/:workspaceId/reports/income-expense",
      requireWorkspaceRole("viewer"),
      queryParams(incomeExpenseQuery),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const q = c.req.valid("query");
        if (!validRange(q)) return c.json(invalidRange, 400);
        if (!(await owns("accounts", workspaceId, q.accountIds)))
          return c.json(invalidReference, 400);
        const from = q.from as MonthKey;
        const to = q.to as MonthKey;
        const [activity, incomeRows] = await Promise.all([
          categoryActivity(db, workspaceId, { from, to, accountIds: q.accountIds }),
          db
            .select({ id: categories.id })
            .from(categories)
            .where(and(eq(categories.workspaceId, workspaceId), eq(categories.kind, "income"))),
        ]);
        const incomeIds = new Set(incomeRows.map((row) => row.id));
        const isIncome = (row: { categoryId: string | null }) =>
          row.categoryId !== null && incomeIds.has(row.categoryId);
        return c.json({
          from,
          to,
          ...incomeExpenseReport(
            monthRange(from, to),
            activity.filter(isIncome),
            activity.filter((row) => !isIncome(row)),
          ),
        });
      },
    )
    .get(
      "/:workspaceId/reports/net-worth",
      requireWorkspaceRole("viewer"),
      queryParams(netWorthQuery),
      async (c) => {
        const q = c.req.valid("query");
        if (!validRange(q)) return c.json(invalidRange, 400);
        const from = q.from as MonthKey;
        const to = q.to as MonthKey;
        const rows = await accountMonthTotals(db, c.get("workspace").id, to);
        const points = netWorthSeries(monthRange(from, to), rows);
        return c.json({ from, to, points, current: points.at(-1) ?? null });
      },
    )
    .get(
      "/:workspaceId/reports/runway",
      requireWorkspaceRole("viewer"),
      queryParams(runwayQuery),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const q = c.req.valid("query");
        if (!validRange(q)) return c.json(invalidRange, 400);
        if (!(await owns("accounts", workspaceId, q.accountIds)))
          return c.json(invalidReference, 400);
        const from = q.from as MonthKey;
        const to = q.to as MonthKey;
        const now = today();
        const currentMonth = now.slice(0, 7) as MonthKey;

        // The averages look back 12 months from the first point and reach up to today.
        const spendingFrom = addMonths([from, currentMonth].sort()[0] ?? from, -11);
        const spendingTo = [to, currentMonth].sort().at(-1) ?? to;
        const [available, activity, startMonth, incomeRows] = await Promise.all([
          availableMoney(db, workspaceId, { to, today: now, accountIds: q.accountIds }),
          // Spending counts over all on-budget accounts: every expense has to be covered.
          categoryActivity(db, workspaceId, { from: spendingFrom, to: spendingTo }),
          firstTransactionMonth(db, workspaceId),
          db
            .select({ id: categories.id })
            .from(categories)
            .where(and(eq(categories.workspaceId, workspaceId), eq(categories.kind, "income"))),
        ]);
        const incomeIds = new Set(incomeRows.map((row) => row.id));
        const spending = activity.filter(
          (row) => row.categoryId === null || !incomeIds.has(row.categoryId),
        );
        const report = runwayReport({
          months: monthRange(from, to),
          balances: available.months,
          availableToday: available.today,
          spending,
          currentMonth,
          startMonth,
        });
        return c.json({ from, to, ...report, current: { date: now, ...report.current } });
      },
    );
}
