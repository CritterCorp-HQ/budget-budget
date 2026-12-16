/**
 * `/api/workspaces/:workspaceId/months/:month`: the budget screen for one month and the two ways to
 * change it (docs/domain/budgeting.md). Read: viewer. Write: editor.
 *
 * Writes answer with the new month summary, so the screen updates without a second request.
 * Assigning or moving ahead is not restricted: amounts may exceed what's available (the screen
 * shows overspending and a negative Ready to Assign as warnings).
 */
import { isMonthKey, type MonthKey } from "@budget-budget/core";
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { authMiddleware, SessionEnv } from "../auth/middleware.ts";
import { findRegularCategory } from "../categories/routes.ts";
import type { Database } from "../db/client.ts";
import { isUuid } from "../lib/uuid.ts";
import { jsonBody } from "../lib/validate.ts";
import { loadAverages, visibleCategoryIds } from "./averages.ts";
import { monthSummary } from "./summary.ts";

const amount = z.number().int().safe();
const assign = z.object({ assigned: amount });
const assignAverage = z.object({
  source: z.enum(["assigned", "spent"]),
  period: z.enum(["last3", "all"]),
  categoryIds: z.array(z.uuid()).max(1000).optional(),
});
const READY_TO_ASSIGN = "ready_to_assign";
const endpoint = z.union([z.literal(READY_TO_ASSIGN), z.uuid()]);
const move = z
  .object({ from: endpoint, to: endpoint, amount: amount.positive() })
  .refine((v) => v.from !== v.to);

export function budgetMonthRoutes({
  db,
  mw: { requireAccess, requireWorkspaceRole },
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
}) {
  const notFound = { error: "not_found" as const };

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

  return new Hono<SessionEnv>()
    .use("*", requireAccess)
    .get("/:workspaceId/months/:month", requireWorkspaceRole("viewer"), async (c) => {
      const month = c.req.param("month");
      if (!isMonthKey(month)) return c.json(notFound, 404);
      return c.json(await monthSummary(db, c.get("workspace").id, month));
    })
    .get("/:workspaceId/months/:month/averages", requireWorkspaceRole("viewer"), async (c) => {
      const month = c.req.param("month");
      if (!isMonthKey(month)) return c.json(notFound, 404);
      return c.json((await loadAverages(db, c.get("workspace").id, month)).averages);
    })
    .put(
      "/:workspaceId/months/:month/categories/:categoryId",
      requireWorkspaceRole("editor"),
      jsonBody(assign),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const month = c.req.param("month");
        const categoryId = c.req.param("categoryId");
        if (!isMonthKey(month) || !isUuid(categoryId)) return c.json(notFound, 404);
        const { assigned } = c.req.valid("json");
        const found = await db.transaction(async (tx) => {
          // The income category is not regular: nothing can be assigned to it.
          if (!(await findRegularCategory(tx, workspaceId, categoryId))) return false;
          await tx.execute(sql`
            insert into category_months (category_id, month, assigned)
            values (${categoryId}::uuid, ${`${month}-01`}::date, ${assigned})
            on conflict (category_id, month) do update set assigned = excluded.assigned`);
          return true;
        });
        if (!found) return c.json(notFound, 404);
        return c.json(await monthSummary(db, workspaceId, month));
      },
    )
    .post(
      "/:workspaceId/months/:month/assign-average",
      requireWorkspaceRole("editor"),
      jsonBody(assignAverage),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const month = c.req.param("month");
        if (!isMonthKey(month)) return c.json(notFound, 404);
        const { source, period, categoryIds } = c.req.valid("json");
        const result = await db.transaction(async (tx) => {
          // Serializes concurrent quick budgeting of one budget.
          await tx.execute(sql`select 1 from workspaces where id = ${workspaceId} for update`);
          for (const id of new Set(categoryIds)) {
            if (!(await findRegularCategory(tx, workspaceId, id)))
              return "invalid_reference" as const;
          }
          const { averages, assignedNow } = await loadAverages(tx, workspaceId, month);
          if (averages.months[period] === 0) return "no_history" as const;
          // Without ids: the visible regular categories (not hidden, group not hidden).
          const ids = categoryIds ?? (await visibleCategoryIds(tx, workspaceId));
          for (const id of new Set(ids)) {
            const value = averages.categories[id]?.[period][source] ?? 0;
            if (value === (assignedNow.get(id) ?? 0)) continue;
            await tx.execute(sql`
              insert into category_months (category_id, month, assigned)
              values (${id}::uuid, ${`${month}-01`}::date, ${value})
              on conflict (category_id, month) do update set assigned = excluded.assigned`);
          }
          return await monthSummary(tx, workspaceId, month);
        });
        if (result === "invalid_reference") return c.json({ error: result }, 400);
        if (result === "no_history") return c.json({ error: result }, 409);
        return c.json(result);
      },
    )
    .post(
      "/:workspaceId/months/:month/move",
      requireWorkspaceRole("editor"),
      jsonBody(move),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const month = c.req.param("month");
        if (!isMonthKey(month)) return c.json(notFound, 404);
        const { from, to, amount } = c.req.valid("json");
        if (from === READY_TO_ASSIGN && to === READY_TO_ASSIGN) {
          return c.json({ error: "invalid_request" as const }, 400);
        }
        const ok = await db.transaction(async (tx) => {
          for (const id of [from, to]) {
            if (id !== READY_TO_ASSIGN && !(await findRegularCategory(tx, workspaceId, id))) {
              return false;
            }
          }
          // Ready to Assign is the pool: taking from it assigns, giving to it un-assigns.
          if (from !== READY_TO_ASSIGN) await addAssigned(tx, from, month, -amount);
          if (to !== READY_TO_ASSIGN) await addAssigned(tx, to, month, amount);
          return true;
        });
        if (!ok) return c.json({ error: "invalid_reference" as const }, 400);
        return c.json(await monthSummary(db, workspaceId, month));
      },
    );
}
