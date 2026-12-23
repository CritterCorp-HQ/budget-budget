/**
 * `/api/workspaces/:workspaceId/budget-settings`: the budget side of a workspace, its main
 * currency, budgeting method and inflation settings
 * (docs/domain/data-model.md#budget-settings).
 *
 * Any member reads (API tokens too); only owners change the currency, and only while the budget
 * has no account yet, because every amount is stored in minor units of that currency. Owners and
 * editors change the expected inflation and the region (`…/budget-settings/inflation`).
 */
import { DEFAULT_INFLATION_REGION, INFLATION_AGGREGATES, MAX_RATE } from "@budget-budget/core";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { authMiddleware, SessionEnv, WorkspaceEnv } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import { accounts, budgetSettings, priceSeries } from "../db/schema.ts";
import type { InflationRunner } from "../inflation/runner.ts";
import { availableCountries, loadRegion } from "../inflation/store.ts";
import { localToday, type Today } from "../lib/clock.ts";
import { jsonBody } from "../lib/validate.ts";

const changeCurrency = z.object({
  currency: z
    .string()
    .regex(/^[A-Za-z]{3}$/)
    .transform((c) => c.toUpperCase()),
});

const changeInflation = z.object({
  /** Millionths of a percent per year: 2 % = 2000000. */
  expectedInflation: z.number().int().min(0).max(MAX_RATE).optional(),
  /** IMF code of the region past values are compared with; null turns the comparison off. */
  region: z.string().max(8).nullable().optional(),
});

/** Budgets in euro start with Germany, others without a region. */
export const defaultRegion = (currency: string) =>
  currency === "EUR" ? DEFAULT_INFLATION_REGION : null;

/** The budget settings of a workspace; every workspace has them from the moment it exists. */
export async function loadBudgetSettings(db: Pick<Database, "select">, workspaceId: string) {
  const [row] = await db
    .select({
      currency: budgetSettings.currency,
      method: budgetSettings.method,
      expectedInflation: budgetSettings.expectedInflation,
      inflationRegion: budgetSettings.inflationRegion,
    })
    .from(budgetSettings)
    .where(eq(budgetSettings.workspaceId, workspaceId));
  if (!row) throw new Error(`workspace ${workspaceId} has no budget settings`);
  return row;
}

export function budgetSettingsRoutes({
  db,
  mw: { requireAccess, noToken, requireWorkspaceRole },
  inflation,
  today = localToday,
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
  inflation: InflationRunner;
  today?: Today | undefined;
}) {
  async function knownRegion(region: string) {
    if ((INFLATION_AGGREGATES as readonly string[]).includes(region)) return true;
    const countries = await availableCountries(db, today());
    // Germany is the default, offered before the first overview has arrived.
    return region === DEFAULT_INFLATION_REGION || countries.some((c) => c.code === region);
  }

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
        const settings = await loadBudgetSettings(db, workspaceId);
        // A region still at its default follows the currency.
        const untouched = settings.inflationRegion === defaultRegion(settings.currency);
        await db
          .update(budgetSettings)
          .set({ currency, ...(untouched && { inflationRegion: defaultRegion(currency) }) })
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
        const { expectedInflation, region } = c.req.valid("json");
        const before = await loadBudgetSettings(db, workspaceId);
        const changed = region !== undefined && region !== before.inflationRegion;
        if (changed && region !== null && !(await knownRegion(region))) {
          return c.json({ error: "unknown_region" as const }, 400);
        }
        if (expectedInflation !== undefined || changed) {
          await db
            .update(budgetSettings)
            .set({
              ...(expectedInflation !== undefined && { expectedInflation }),
              ...(changed && { inflationRegion: region }),
            })
            .where(eq(budgetSettings.workspaceId, workspaceId));
        }
        // Fetched right away, without making the save wait for it.
        if (changed && region && inflation.enabled) await inflation.requestRegion(region);
        return c.json(await loadBudgetSettings(db, workspaceId));
      },
    )
    .post(
      "/:workspaceId/budget-settings/inflation/retry",
      noToken,
      requireWorkspaceRole("editor"),
      async (c) => {
        const { inflationRegion } = await loadBudgetSettings(db, c.get("workspace").id);
        const data = await loadRegion(db, inflationRegion, today(), inflation.enabled);
        // Only while there is nothing stored: stored values are refreshed weekly.
        if (inflationRegion && data.index.length === 0 && inflation.enabled) {
          // Forget the failure, so the screen shows that it is loading again.
          await db
            .update(priceSeries)
            .set({ failedAt: null })
            .where(eq(priceSeries.code, inflationRegion));
          await inflation.requestRegion(inflationRegion);
        }
        return c.body(null, 202);
      },
    );
}
