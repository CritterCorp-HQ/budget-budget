/**
 * `/api/budgets/:budgetId/categories`: the budget's category groups and categories
 * (docs/domain/data-model.md#categories). The built-in income category is returned
 * separately, since it belongs to no group and isn't shown on the budget screen.
 */
import { asc, eq } from "drizzle-orm";
import { Hono } from "hono";
import type { authMiddleware, SessionEnv } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import { categories, categoryGroups } from "../db/schema.ts";

export function categoryRoutes({
  db,
  mw: { requireSession, requireBudgetRole },
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
}) {
  return new Hono<SessionEnv>()
    .use("*", requireSession)
    .get("/:budgetId/categories", requireBudgetRole("viewer"), async (c) => {
      const budgetId = c.get("budget").id;
      const [groupRows, categoryRows] = await Promise.all([
        db
          .select({
            id: categoryGroups.id,
            name: categoryGroups.name,
            sortOrder: categoryGroups.sortOrder,
            hidden: categoryGroups.hidden,
          })
          .from(categoryGroups)
          .where(eq(categoryGroups.budgetId, budgetId))
          .orderBy(asc(categoryGroups.sortOrder), asc(categoryGroups.name)),
        db
          .select({
            id: categories.id,
            kind: categories.kind,
            groupId: categories.groupId,
            name: categories.name,
            sortOrder: categories.sortOrder,
            hidden: categories.hidden,
          })
          .from(categories)
          .where(eq(categories.budgetId, budgetId))
          .orderBy(asc(categories.sortOrder), asc(categories.name)),
      ]);

      const income = categoryRows.find((row) => row.kind === "income");
      if (!income) throw new Error(`budget ${budgetId} has no income category`);
      const groups = groupRows.map((group) => ({
        ...group,
        categories: categoryRows
          .filter((row) => row.kind === "regular" && row.groupId === group.id)
          .map(({ id, name, sortOrder, hidden }) => ({ id, name, sortOrder, hidden })),
      }));
      return c.json({ income: { id: income.id, name: income.name }, groups });
    });
}
