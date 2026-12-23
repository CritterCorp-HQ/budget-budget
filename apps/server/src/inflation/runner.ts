/**
 * Runs the fetches in the background: with pg-boss weekly and with retries, else in-process.
 * Callers only request; nothing waits for the IMF.
 */
import { isNull, lt, or } from "drizzle-orm";
import type { PgBoss } from "pg-boss";
import { priceOverview, priceSeries } from "../db/schema.ts";
import { type FetchDeps, refreshOverview, refreshRegion } from "./fetch.ts";
import { wantedRegions } from "./store.ts";

export const INFLATION_QUEUE = "inflation";
/** Mondays, early. */
export const INFLATION_CRON = "17 3 * * 1";
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const RETRY_DELAYS = [60_000, 120_000, 240_000];

export interface InflationRunner {
  /** Whether the server fetches at all (`INFLATION_DATA_FETCH`). */
  readonly enabled: boolean;
  requestRegion(region: string): Promise<void>;
  requestOverview(): Promise<void>;
}

export const disabledInflationRunner: InflationRunner = {
  enabled: false,
  async requestRegion() {},
  async requestOverview() {},
};

interface Log {
  warn(data: object, message: string): void;
}

/** `null` = the overview. */
type Job = { region: string | null };

async function run(deps: FetchDeps, { region }: Job): Promise<void> {
  await (region ? refreshRegion(deps, region) : refreshOverview(deps));
}

/** Wanted regions with no value yet or older than a week, and a missing overview. */
async function due(deps: FetchDeps, all: boolean): Promise<Job[]> {
  const wanted = await wantedRegions(deps.db);
  const [overview] = await deps.db.select().from(priceOverview).limit(1);
  // Once there is an overview it is kept current, also without an investment account.
  if (all) {
    const regions = wanted.map((region) => ({ region }));
    return overview || regions.length > 0 ? [{ region: null }, ...regions] : [];
  }
  if (wanted.length === 0) return [];
  const stale = await deps.db
    .select({ code: priceSeries.code })
    .from(priceSeries)
    .where(
      or(isNull(priceSeries.fetchedAt), lt(priceSeries.fetchedAt, new Date(Date.now() - WEEK_MS))),
    );
  const known = await deps.db.select({ code: priceSeries.code }).from(priceSeries);
  const fresh = new Set(known.map((r) => r.code).filter((c) => !stale.some((s) => s.code === c)));
  return [
    ...(overview ? [] : [{ region: null }]),
    ...wanted.filter((region) => !fresh.has(region)).map((region) => ({ region })),
  ];
}

export function inProcessInflationRunner(
  deps: FetchDeps,
  { log, delays = RETRY_DELAYS }: { log?: Log | undefined; delays?: readonly number[] } = {},
) {
  const running = new Map<string, Promise<void>>();
  const timers = new Set<NodeJS.Timeout>();
  let stopped = false;
  const wait = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        resolve();
      }, ms);
      timer.unref();
      timers.add(timer);
    });

  async function attempt(job: Job) {
    for (let i = 0; !stopped; i++) {
      try {
        return await run(deps, job);
      } catch (error) {
        log?.warn({ err: error, region: job.region }, "inflation data could not be fetched");
        const delay = delays[i];
        if (delay === undefined) return;
        await wait(delay);
      }
    }
  }
  /** One run per region at a time. */
  function request(job: Job) {
    const key = job.region ?? "";
    if (!running.has(key)) {
      running.set(
        key,
        attempt(job).finally(() => running.delete(key)),
      );
    }
    return Promise.resolve();
  }

  return {
    enabled: true,
    requestRegion: (region: string) => request({ region }),
    requestOverview: () => request({ region: null }),
    async refreshDue(all: boolean) {
      // The overview first: it decides which frequency a country is fetched in.
      for (const job of await due(deps, all)) {
        await request(job);
        if (!job.region) await running.get("");
      }
    },
    /** Resolves once nothing is running (tests). */
    async idle() {
      while (running.size > 0) await Promise.all(running.values());
    },
    stop() {
      stopped = true;
      for (const timer of timers) clearTimeout(timer);
      running.clear();
    },
  };
}

export async function pgBossInflationRunner(
  boss: PgBoss,
  deps: FetchDeps,
  { log, timeZone }: { log?: Log | undefined; timeZone?: string | undefined } = {},
): Promise<InflationRunner> {
  // At most one new job per region and minute: pages poll while something is loading. A request
  // never fails because of the queue.
  const send = async (job: Job) => {
    try {
      await boss.send(INFLATION_QUEUE, job, {
        singletonKey: job.region ?? "overview",
        singletonSeconds: 60,
      });
    } catch (error) {
      log?.warn({ err: error, region: job.region }, "inflation data could not be requested");
    }
  };
  await boss.createQueue(INFLATION_QUEUE, {
    policy: "short",
    retryLimit: 3,
    retryDelay: 60,
    retryBackoff: true,
    retryDelayMax: 3600,
  });
  await boss.work<Job | { weekly: true }>(
    INFLATION_QUEUE,
    { localConcurrency: 1 },
    async ([job]) => {
      if (!job) return;
      if ("weekly" in job.data) {
        for (const next of await due(deps, true)) await send(next);
        return;
      }
      try {
        await run(deps, job.data);
      } catch (error) {
        log?.warn({ err: error, region: job.data.region }, "inflation data could not be fetched");
        throw error;
      }
    },
  );
  await boss.schedule(
    INFLATION_QUEUE,
    INFLATION_CRON,
    { weekly: true },
    {
      ...(timeZone && { tz: timeZone }),
    },
  );
  for (const job of await due(deps, false)) await send(job);
  return {
    enabled: true,
    requestRegion: (region) => send({ region }),
    requestOverview: () => send({ region: null }),
  };
}
