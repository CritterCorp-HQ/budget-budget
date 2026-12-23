/**
 * The stored price indexes: public data, kept once per installation (ADR 0102), and what a
 * budget sees of the series of its region.
 */
import {
  INVESTMENT_ACCOUNT_TYPES,
  type IndexValue,
  indexOutdated,
  usableIndex,
} from "@budget-budget/core";
import { and, asc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { accounts, budgetSettings, priceIndex, priceOverview, priceSeries } from "../db/schema.ts";

export type InflationStatus = "none" | "ok" | "outdated" | "loading" | "failed" | "disabled";

export interface RegionData {
  status: InflationStatus;
  /** The month of the last value, or null without values. */
  latestMonth: string | null;
  /** The usable series, empty without values. */
  index: IndexValue[];
}

/** What is known about a region on `today`; `enabled` is whether the server fetches at all. */
export async function loadRegion(
  db: Pick<Database, "select">,
  region: string | null,
  today: string,
  enabled: boolean,
): Promise<RegionData> {
  if (!region) return { status: "none", latestMonth: null, index: [] };
  const rows = await db
    .select({ month: priceIndex.month, value: priceIndex.value })
    .from(priceIndex)
    .where(eq(priceIndex.code, region))
    .orderBy(asc(priceIndex.month));
  const index = usableIndex(rows.map((r) => ({ month: r.month.slice(0, 7), value: r.value })));
  const latestMonth = index.at(-1)?.month ?? null;
  if (latestMonth) {
    const status = indexOutdated(latestMonth, today) ? "outdated" : "ok";
    return { status, latestMonth, index };
  }
  if (!enabled) return { status: "disabled", latestMonth, index };
  const [series] = await db
    .select({ failedAt: priceSeries.failedAt })
    .from(priceSeries)
    .where(eq(priceSeries.code, region));
  return { status: series?.failedAt ? "failed" : "loading", latestMonth, index };
}

/** The countries with values from the last twelve months, by their latest month. */
export async function availableCountries(
  db: Pick<Database, "select">,
  today: string,
): Promise<{ code: string; latestMonth: string }[]> {
  const rows = await db.select().from(priceOverview);
  const latest = new Map<string, string>();
  for (const row of rows) {
    const month = row.latestMonth.slice(0, 7);
    if (month > (latest.get(row.code) ?? "")) latest.set(row.code, month);
  }
  return [...latest]
    .filter(([, month]) => !indexOutdated(month, today))
    .map(([code, latestMonth]) => ({ code, latestMonth }))
    .sort((a, b) => a.code.localeCompare(b.code));
}

/** The regions of budgets that have an open investment or savings account. */
export async function wantedRegions(db: Pick<Database, "selectDistinct">): Promise<string[]> {
  const rows = await db
    .selectDistinct({ region: budgetSettings.inflationRegion })
    .from(budgetSettings)
    .innerJoin(accounts, eq(accounts.workspaceId, budgetSettings.workspaceId))
    .where(
      and(
        isNotNull(budgetSettings.inflationRegion),
        inArray(accounts.type, [...INVESTMENT_ACCOUNT_TYPES]),
        isNull(accounts.closedAt),
      ),
    );
  return rows.flatMap((r) => (r.region ? [r.region] : []));
}
