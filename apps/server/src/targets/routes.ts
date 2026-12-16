/**
 * Category targets (docs/domain/budgeting.md#targets, ADR 0015). Read: with the month summary
 * (`GET months/:month`). Write: editor.
 *
 * - `PUT categories/:categoryId/target` sets (replaces) the category's target, `DELETE` removes it.
 *   The income category has none (404, like assigning to it).
 * - `POST months/:month/assign-needed` adds `needed` to the assigned amount of each category with a
 *   target (all of them, or the `categoryIds` given) in one transaction and answers with the new
 *   month summary. Ids of other workspaces are 400 `invalid_reference`. With `withinAvailable` only
 *   Ready to Assign is distributed, top to bottom in display order (the last one may get less).
 */
import { distributeNeeded, isMonthKey, type MonthKey } from "@budget-budget/core";
import { asc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { authMiddleware, SessionEnv } from "../auth/middleware.ts";
import { monthSummary } from "../budget-months/summary.ts";
import { findRegularCategory } from "../categories/routes.ts";
import type { Database } from "../db/client.ts";
import { categories, categoryGroups, categoryTargets } from "../db/schema.ts";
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
const assignNeeded = z.object({
  categoryIds: z.array(z.uuid()).max(1000).optional(),
  withinAvailable: z.boolean().optional(),
});

export function targetRoutes({
  db,
  mw: { requireAccess, requireWorkspaceRole },
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
}) {
  const notFound = { error: "not_found" as const };

  return new Hono<SessionEnv>()
    .use("*", requireAccess)
    .put(
      "/:workspaceId/categories/:categoryId/target",
      requireWorkspaceRole("editor"),
      jsonBody(body),
      async (c) => {
        const workspaceId = c.get("workspace").id;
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
          if (!(await findRegularCategory(tx, workspaceId, categoryId))) return false;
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
    .delete(
      "/:workspaceId/categories/:categoryId/target",
      requireWorkspaceRole("editor"),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const categoryId = c.req.param("categoryId");
        if (!isUuid(categoryId)) return c.json(notFound, 404);
        const found = await db.transaction(async (tx) => {
          if (!(await findRegularCategory(tx, workspaceId, categoryId))) return false;
          const removed = await tx
            .delete(categoryTargets)
            .where(eq(categoryTargets.categoryId, categoryId))
            .returning({ id: categoryTargets.categoryId });
          return removed.length > 0;
        });
        if (!found) return c.json(notFound, 404);
        return c.body(null, 204);
      },
    )
    .post(
      "/:workspaceId/months/:month/assign-needed",
      requireWorkspaceRole("editor"),
      jsonBody(assignNeeded),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const monthKey = c.req.param("month");
        if (!isMonthKey(monthKey)) return c.json(notFound, 404);
        const { categoryIds, withinAvailable } = c.req.valid("json");
        const result = await db.transaction(async (tx) => {
          // Serializes concurrent "assign needed" of one budget, so nothing is assigned twice.
          await tx.execute(sql`select 1 from workspaces where id = ${workspaceId} for update`);
          for (const id of categoryIds ?? []) {
            if (!(await findRegularCategory(tx, workspaceId, id))) return null;
          }
          const summary = await monthSummary(tx, workspaceId, monthKey);
          const wanted = categoryIds ? new Set(categoryIds) : null;
          const order = withinAvailable
            ? await displayOrder(tx, workspaceId)
            : Object.keys(summary.categories);
          const needs = order
            .filter((id) => !wanted || wanted.has(id))
            .map((id) => ({ id, needed: summary.categories[id]?.target?.needed ?? 0 }));
          const amounts = withinAvailable
            ? distributeNeeded(needs, summary.readyToAssign)
            : new Map(needs.filter((n) => n.needed > 0).map((n) => [n.id, n.needed]));
          let changed = false;
          for (const [id, delta] of amounts) {
            await addAssigned(tx, id, monthKey, delta);
            changed = true;
          }
          return changed ? await monthSummary(tx, workspaceId, monthKey) : summary;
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

/** Regular category ids as the budget screen lists them: by group, then by position. */
async function displayOrder(tx: Pick<Database, "select">, workspaceId: string) {
  const rows = await tx
    .select({ id: categories.id })
    .from(categories)
    .innerJoin(categoryGroups, eq(categoryGroups.id, categories.groupId))
    .where(eq(categories.workspaceId, workspaceId))
    .orderBy(
      asc(categoryGroups.sortOrder),
      asc(categoryGroups.name),
      asc(categories.sortOrder),
      asc(categories.name),
    );
  return rows.map((row) => row.id);
}
