/**
 * Category targets (docs/domain/budgeting.md#targets, ADR 0015). Read: with the month summary
 * (`GET months/:month`). Write: editor.
 *
 * - `PUT categories/:categoryId/target` sets (replaces) the category's target, `DELETE` removes it.
 *   The income category has none (404, like assigning to it).
 * - `POST months/:month/assign-needed` adds `needed` to the assigned amount of each category with a
 *   target (all of them, or the `categoryIds` given) in one transaction and answers with the new
 *   month summary. Ids of other budgets are 400 `invalid_reference`.
 */
import { isMonthKey, type MonthKey } from "@budget-budget/core";
import { eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { authMiddleware, SessionEnv } from "../auth/middleware.ts";
import { monthSummary } from "../budget-months/summary.ts";
import { findRegularCategory } from "../categories/routes.ts";
import type { Database } from "../db/client.ts";
import { categoryTargets } from "../db/schema.ts";
import { isUuid } from "../lib/uuid.ts";
import { jsonBody } from "../lib/validate.ts";

const amount = z.number().int().positive().safe();
const date = z.string().refine((value) => {
  const parsed = new Date(`${value}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && parsed.toISOString().slice(0, 10) === value;
}, "date");
const month = z.string().refine(isMonthKey, "month");

const body = z.discriminatedUnion("type", [
  z.object({ type: z.literal("balance"), amount }),
  z.object({ type: z.literal("balance_by_date"), amount, month }),
  z.object({
    type: z.literal("set_aside"),
    amount,
    unit: z.enum(["weeks", "months", "years"]),
    count: z.number().int().min(1).max(520),
    due: date,
  }),
  z.object({
    type: z.literal("refill"),
    amount,
    unit: z.enum(["weeks", "months", "years"]).default("months"),
    count: z.number().int().min(1).max(520),
    due: date,
  }),
]);
const assignNeeded = z.object({ categoryIds: z.array(z.uuid()).max(1000).optional() });

export function targetRoutes({
  db,
  mw: { requireSession, requireBudgetRole },
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
}) {
  const notFound = { error: "not_found" as const };

  return new Hono<SessionEnv>()
    .use("*", requireSession)
    .put(
      "/:budgetId/categories/:categoryId/target",
      requireBudgetRole("editor"),
      jsonBody(body),
      async (c) => {
        const budgetId = c.get("budget").id;
        const categoryId = c.req.param("categoryId");
        if (!isUuid(categoryId)) return c.json(notFound, 404);
        const input = c.req.valid("json");
        const fields = {
          type: input.type,
          amount: input.amount,
          targetMonth: input.type === "balance_by_date" ? `${input.month}-01` : null,
          periodUnit: input.type === "set_aside" || input.type === "refill" ? input.unit : null,
          periodCount: input.type === "set_aside" || input.type === "refill" ? input.count : null,
          dueDate: input.type === "set_aside" || input.type === "refill" ? input.due : null,
        } as const;
        const found = await db.transaction(async (tx) => {
          if (!(await findRegularCategory(tx, budgetId, categoryId))) return false;
          await tx
            .insert(categoryTargets)
            .values({ categoryId, ...fields })
            .onConflictDoUpdate({
              target: categoryTargets.categoryId,
              set: { ...fields, updatedAt: new Date() },
            });
          return true;
        });
        if (!found) return c.json(notFound, 404);
        return c.json(input);
      },
    )
    .delete("/:budgetId/categories/:categoryId/target", requireBudgetRole("editor"), async (c) => {
      const budgetId = c.get("budget").id;
      const categoryId = c.req.param("categoryId");
      if (!isUuid(categoryId)) return c.json(notFound, 404);
      const found = await db.transaction(async (tx) => {
        if (!(await findRegularCategory(tx, budgetId, categoryId))) return false;
        const removed = await tx
          .delete(categoryTargets)
          .where(eq(categoryTargets.categoryId, categoryId))
          .returning({ id: categoryTargets.categoryId });
        return removed.length > 0;
      });
      if (!found) return c.json(notFound, 404);
      return c.body(null, 204);
    })
    .post(
      "/:budgetId/months/:month/assign-needed",
      requireBudgetRole("editor"),
      jsonBody(assignNeeded),
      async (c) => {
        const budgetId = c.get("budget").id;
        const monthKey = c.req.param("month");
        if (!isMonthKey(monthKey)) return c.json(notFound, 404);
        const { categoryIds } = c.req.valid("json");
        const result = await db.transaction(async (tx) => {
          // Serializes concurrent "assign needed" of one budget, so nothing is assigned twice.
          await tx.execute(sql`select 1 from budgets where id = ${budgetId} for update`);
          for (const id of categoryIds ?? []) {
            if (!(await findRegularCategory(tx, budgetId, id))) return null;
          }
          const summary = await monthSummary(tx, budgetId, monthKey);
          const wanted = categoryIds ? new Set(categoryIds) : null;
          let changed = false;
          for (const [id, row] of Object.entries(summary.categories)) {
            if (!row.target || row.target.needed <= 0 || (wanted && !wanted.has(id))) continue;
            await addAssigned(tx, id, monthKey, row.target.needed);
            changed = true;
          }
          return changed ? await monthSummary(tx, budgetId, monthKey) : summary;
        });
        if (!result) return c.json({ error: "invalid_reference" as const }, 400);
        return c.json(result);
      },
    );
}

/** Adds `delta` to a category's assigned amount in a month (creating the row on demand). */
const addAssigned = (
  tx: Pick<Database, "execute">,
  categoryId: string,
  month: MonthKey,
  delta: number,
) =>
  tx.execute(sql`
    insert into category_months (category_id, month, assigned)
    values (${categoryId}::uuid, ${`${month}-01`}::date, ${delta})
    on conflict (category_id, month)
    do update set assigned = category_months.assigned + excluded.assigned`);
