/**
 * `/api/workspaces/:workspaceId/budget-settings`: the budget side of a workspace, its main
 * currency, budgeting method and expected inflation (docs/domain/data-model.md#budget-settings).
 *
 * Any member reads (API tokens too); only owners change the currency, and only while the budget
 * has no account yet, because every amount is stored in minor units of that currency. Owners and
 * editors change the expected inflation (`…/budget-settings/inflation`).
 */
import { MAX_RATE } from "@budget-budget/core";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { authMiddleware, SessionEnv, WorkspaceEnv } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import { accounts, budgetSettings } from "../db/schema.ts";
import { jsonBody } from "../lib/validate.ts";

const changeCurrency = z.object({
  currency: z
    .string()
    .regex(/^[A-Za-z]{3}$/)
    .transform((c) => c.toUpperCase()),
});

const changeInflation = z.object({
  /** Millionths of a percent per year: 2 % = 2000000. */
  expectedInflation: z.number().int().min(0).max(MAX_RATE),
});

/** The budget settings of a workspace; every workspace has them from the moment it exists. */
export async function loadBudgetSettings(db: Pick<Database, "select">, workspaceId: string) {
  const [row] = await db
    .select({
      currency: budgetSettings.currency,
      method: budgetSettings.method,
      expectedInflation: budgetSettings.expectedInflation,
    })
    .from(budgetSettings)
    .where(eq(budgetSettings.workspaceId, workspaceId));
  if (!row) throw new Error(`workspace ${workspaceId} has no budget settings`);
  return row;
}

export function budgetSettingsRoutes({
  db,
  mw: { requireAccess, noToken, requireWorkspaceRole },
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
}) {
  return new Hono<SessionEnv & WorkspaceEnv>()
    .use("/:workspaceId/budget-settings", requireAccess)
    .use("/:workspaceId/budget-settings/*", requireAccess)
    .get("/:workspaceId/budget-settings", requireWorkspaceRole("viewer"), async (c) =>
      c.json(await loadBudgetSettings(db, c.get("workspace").id)),
    )
    .patch(
      "/:workspaceId/budget-settings",
      noToken,
      requireWorkspaceRole("owner"),
      jsonBody(changeCurrency),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const { currency } = c.req.valid("json");
        const [existing] = await db
          .select({ id: accounts.id })
          .from(accounts)
          .where(eq(accounts.workspaceId, workspaceId))
          .limit(1);
        if (existing) return c.json({ error: "has_accounts" as const }, 409);
        await db
          .update(budgetSettings)
          .set({ currency })
          .where(eq(budgetSettings.workspaceId, workspaceId));
        return c.json(await loadBudgetSettings(db, workspaceId));
      },
    )
    .patch(
      "/:workspaceId/budget-settings/inflation",
      noToken,
      requireWorkspaceRole("editor"),
      jsonBody(changeInflation),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        await db
          .update(budgetSettings)
          .set(c.req.valid("json"))
          .where(eq(budgetSettings.workspaceId, workspaceId));
        return c.json(await loadBudgetSettings(db, workspaceId));
      },
    );
}
