/**
 * `/api/workspaces/:workspaceId/inflation`: what the budget's inflation settings offer to choose
 * from (docs/domain/investments.md#inflation, ADR 0102). Any member reads.
 */
import { AVERAGE_PERIODS, averageInflation } from "@budget-budget/core";
import { and, count, eq, isNotNull } from "drizzle-orm";
import { Hono } from "hono";
import type { authMiddleware, SessionEnv, WorkspaceEnv } from "../auth/middleware.ts";
import { loadBudgetSettings } from "../budget-settings/routes.ts";
import type { Database } from "../db/client.ts";
import { accounts, investmentTerms, priceOverview } from "../db/schema.ts";
import { localToday, type Today } from "../lib/clock.ts";
import type { InflationRunner } from "./runner.ts";
import { availableCountries, loadRegion } from "./store.ts";

export function inflationRoutes({
  db,
  mw: { requireAccess, requireWorkspaceRole },
  inflation,
  today = localToday,
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
  inflation: InflationRunner;
  today?: Today | undefined;
}) {
  return new Hono<SessionEnv & WorkspaceEnv>()
    .use("/:workspaceId/inflation", requireAccess)
    .get("/:workspaceId/inflation", requireWorkspaceRole("viewer"), async (c) => {
      const workspaceId = c.get("workspace").id;
      const settings = await loadBudgetSettings(db, workspaceId);
      const now = today();
      const data = await loadRegion(db, settings.inflationRegion, now, inflation.enabled);
      const [overview] = await db.select().from(priceOverview).limit(1);
      if (!overview && inflation.enabled) await inflation.requestOverview();
      const [targets] = await db
        .select({ n: count() })
        .from(investmentTerms)
        .innerJoin(accounts, eq(accounts.id, investmentTerms.accountId))
        .where(
          and(eq(accounts.workspaceId, workspaceId), isNotNull(investmentTerms.targetPriceBasis)),
        );
      return c.json({
        expectedInflation: settings.expectedInflation,
        region: settings.inflationRegion,
        status: data.status,
        latestMonth: data.latestMonth,
        /** Without fetching and without stored values there is nothing to choose from. */
        choosable: inflation.enabled || overview !== undefined || data.index.length > 0,
        countries: await availableCountries(db, now),
        countriesLoading: !overview && inflation.enabled,
        suggestions:
          data.status === "ok"
            ? AVERAGE_PERIODS.flatMap((months) => {
                const rate = averageInflation(data.index, months);
                return rate === null ? [] : [{ months, rate }];
              })
            : [],
        purchasingPowerTargets: targets?.n ?? 0,
      });
    });
}
