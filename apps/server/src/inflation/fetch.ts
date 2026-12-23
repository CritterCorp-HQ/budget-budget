/**
 * Fetches the price indexes and replaces what is stored (ADR 0102). A failure or an implausible
 * answer leaves the stored values alone and throws, so the caller can retry.
 */
import { INFLATION_AGGREGATES, indexOutdated, monthDistance } from "@budget-budget/core";
import { eq, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { priceIndex, priceOverview, priceSeries } from "../db/schema.ts";
import {
  type Frequency,
  fetchOverview,
  fetchSeries,
  type Observation,
} from "../integrations/imf/client.ts";

export interface FetchDeps {
  db: Database;
  fetch: typeof globalThis.fetch;
  today: () => string;
}

/** Fewer values than this share of the stored ones is not a revision but a broken answer. */
const PLAUSIBLE_SHARE = 0.9;
const CHUNK = 1000;

const firstOfMonth = (month: string) => `${month}-01`;

export async function refreshOverview({ db, fetch }: FetchDeps): Promise<void> {
  const rows: (typeof priceOverview.$inferInsert)[] = [];
  for (const frequency of ["M", "Q"] as const) {
    const observations = await fetchOverview(fetch, frequency);
    if (observations.length === 0) throw new Error(`IMF overview (${frequency}) has no values`);
    const latest = new Map<string, string>();
    for (const o of observations) {
      if (o.month > (latest.get(o.code) ?? "")) latest.set(o.code, o.month);
    }
    for (const [code, month] of latest) {
      rows.push({ code, frequency, latestMonth: firstOfMonth(month) });
    }
  }
  await db.transaction(async (tx) => {
    await tx.delete(priceOverview);
    await tx.insert(priceOverview).values(rows);
  });
}

/**
 * The frequencies worth fetching for a region: aggregates are monthly; for a country those the
 * overview lists as up to date (else any it lists).
 */
async function candidates(deps: FetchDeps, region: string): Promise<Frequency[]> {
  if ((INFLATION_AGGREGATES as readonly string[]).includes(region)) return ["M"];
  const read = () => deps.db.select().from(priceOverview).where(eq(priceOverview.code, region));
  let rows = await read();
  if (rows.length === 0) {
    const [any] = await deps.db.select({ code: priceOverview.code }).from(priceOverview).limit(1);
    if (!any) {
      await refreshOverview(deps);
      rows = await read();
    }
  }
  const current = rows.filter((r) => !indexOutdated(r.latestMonth.slice(0, 7), deps.today()));
  const listed = (current.length > 0 ? current : rows).map((r) => r.frequency);
  return listed.length > 0 ? listed.sort() : ["M"];
}

/** The series reaching furthest back; monthly on a tie. Never mixed. */
async function bestSeries(deps: FetchDeps, region: string) {
  let best: { frequency: Frequency; values: Observation[]; first: string } | undefined;
  for (const frequency of await candidates(deps, region)) {
    const values = await fetchSeries(deps.fetch, region, frequency);
    if (values.length === 0) continue;
    const first = values.map((v) => v.month).sort()[0] ?? "";
    // A quarter's middle month is one month after its start.
    if (!best || monthDistance(first, best.first) > 1) best = { frequency, values, first };
  }
  return best;
}

async function replaceSeries(deps: FetchDeps, region: string): Promise<void> {
  const best = await bestSeries(deps, region);
  if (!best) throw new Error(`IMF has no values for ${region}`);
  const byMonth = new Map(best.values.map((v) => [v.month, v.value]));
  await deps.db.transaction(async (tx) => {
    const [stored] = await tx.select().from(priceSeries).where(eq(priceSeries.code, region));
    const [{ n } = { n: 0 }] = await tx
      .select({ n: sql<number>`count(*)`.mapWith(Number) })
      .from(priceIndex)
      .where(eq(priceIndex.code, region));
    if (stored?.frequency === best.frequency && byMonth.size < n * PLAUSIBLE_SHARE) {
      throw new Error(`IMF sent ${byMonth.size} values for ${region}, ${n} are stored`);
    }
    const values = { frequency: best.frequency, fetchedAt: new Date(), failedAt: null };
    await tx
      .insert(priceSeries)
      .values({ code: region, ...values })
      .onConflictDoUpdate({ target: priceSeries.code, set: values });
    await tx.delete(priceIndex).where(eq(priceIndex.code, region));
    const rows = [...byMonth].map(([month, value]) => ({
      code: region,
      month: firstOfMonth(month),
      value,
    }));
    for (let i = 0; i < rows.length; i += CHUNK) {
      await tx.insert(priceIndex).values(rows.slice(i, i + CHUNK));
    }
  });
}

export async function refreshRegion(deps: FetchDeps, region: string): Promise<void> {
  try {
    await replaceSeries(deps, region);
  } catch (error) {
    const failedAt = new Date();
    await deps.db
      .insert(priceSeries)
      .values({ code: region, failedAt })
      .onConflictDoUpdate({ target: priceSeries.code, set: { failedAt } });
    throw error;
  }
}
