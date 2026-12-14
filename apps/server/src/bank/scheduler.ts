/**
 * Runs bank syncs in the background with pg-boss (ADR 0006): a cron schedule per connection,
 * on-demand syncs, retries for transient errors. pg-boss keeps its state in its own schema in
 * the application's PostgreSQL. This file is deliberately thin; the work happens in `sync.ts`.
 */
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { PgBoss } from "pg-boss";
import { bankConnections, type syncSchedule } from "../db/schema.ts";
import { bookReturnsAll } from "../investments/booking.ts";
import { localToday } from "../lib/clock.ts";
import { bookInterestAll } from "../loans/booking.ts";
import { materializeDue } from "../scheduled/materialize.ts";
import type { Importer } from "./importer.ts";
import { type SyncDeps, type SyncOptions, syncConnection } from "./sync.ts";

export const SYNC_QUEUE = "bank-sync";
/** Enters due scheduled transactions (ADR 0013) once a day, shortly after midnight. */
export const SCHEDULED_QUEUE = "scheduled-transactions";
export const SCHEDULED_CRON = "2 0 * * *";

type Schedule = (typeof syncSchedule.enumValues)[number];

/** Hours (container time zone) at which each schedule syncs. */
const HOURS: Record<Exclude<Schedule, "off">, readonly number[]> = {
  daily: [6],
  twice_daily: [6, 18],
  four_times_daily: [0, 6, 12, 18],
};

/**
 * Cron expression for a schedule, or null for "off". The minute is derived from the connection
 * id (0–14) so that several connections don't all hit their banks at the same second.
 */
export function cronFor(schedule: Schedule, connectionId: string): string | null {
  if (schedule === "off") return null;
  const minute = createHash("sha256").update(connectionId).digest().readUInt8(0) % 15;
  return `${minute} ${HOURS[schedule].join(",")} * * *`;
}

interface JobData {
  connectionId: string;
  trigger: SyncOptions["trigger"];
  psu?: SyncOptions["psu"];
}

export interface BankScheduler extends Importer {
  /** Creates pg-boss' schema if needed, starts the worker and reconciles all schedules. */
  start(): Promise<void>;
  /** Stops taking jobs and waits (briefly) for running ones. */
  stop(): Promise<void>;
}

export function createScheduler(
  deps: SyncDeps,
  { databaseUrl, timeZone = localTimeZone() }: { databaseUrl: string; timeZone?: string },
): BankScheduler {
  const boss = new PgBoss({ connectionString: databaseUrl });
  boss.on("error", (error) => deps.log?.error({ error }, "pg-boss error"));

  async function reschedule(connectionId: string) {
    const [connection] = await deps.db
      .select({ status: bankConnections.status, syncSchedule: bankConnections.syncSchedule })
      .from(bankConnections)
      .where(eq(bankConnections.id, connectionId));
    const cron =
      connection?.status === "active" ? cronFor(connection.syncSchedule, connectionId) : null;
    if (!cron) {
      await boss.unschedule(SYNC_QUEUE, connectionId);
      return;
    }
    const data: JobData = { connectionId, trigger: "scheduled" };
    await boss.schedule(SYNC_QUEUE, cron, data, {
      key: connectionId,
      tz: timeZone,
      singletonKey: connectionId,
    });
  }

  async function syncNow(connectionId: string, options: SyncOptions) {
    const outcome = await syncConnection(deps, connectionId, options);
    // Consent may have just expired: stop the schedule.
    await reschedule(connectionId);
    return outcome;
  }

  return {
    async start() {
      await boss.start();
      // Failed jobs are retried with exponential backoff (1 min, 2, 4, … up to 1 h), three times.
      await boss.createQueue(SYNC_QUEUE, {
        policy: "short",
        retryLimit: 3,
        retryDelay: 60,
        retryBackoff: true,
        retryDelayMax: 3600,
      });
      await boss.work<JobData>(SYNC_QUEUE, { localConcurrency: 1 }, async ([job]) => {
        if (!job) return;
        const { connectionId, trigger, psu } = job.data;
        const outcome = await syncConnection(deps, connectionId, { trigger, psu });
        await reschedule(connectionId);
        // Throwing makes pg-boss retry; only transient errors are worth it.
        if (outcome.kind === "done" && outcome.retryable) {
          throw new Error(outcome.run.error ?? "sync failed");
        }
      });

      await boss.createQueue(SCHEDULED_QUEUE, {
        policy: "short",
        retryLimit: 3,
        retryDelay: 60,
        retryBackoff: true,
        retryDelayMax: 3600,
      });
      await boss.work(SCHEDULED_QUEUE, { localConcurrency: 1 }, async () => {
        const today = deps.today ?? localToday;
        await materializeDue(deps.db, { today: today(), log: deps.log });
        await bookInterestAll(deps.db, today, deps.log);
        await bookReturnsAll(deps.db, today, deps.log);
      });
      await boss.schedule(SCHEDULED_QUEUE, SCHEDULED_CRON, {}, { tz: timeZone });

      const connections = await deps.db.select({ id: bankConnections.id }).from(bankConnections);
      for (const { id } of connections) await reschedule(id);
      // Schedules of connections that no longer exist.
      const known = new Set(connections.map((c) => c.id));
      for (const schedule of await boss.getSchedules(SYNC_QUEUE)) {
        if (!known.has(schedule.key)) await boss.unschedule(SYNC_QUEUE, schedule.key);
      }
    },

    async stop() {
      await boss.stop({ graceful: true, timeout: 10_000 });
    },

    syncNow,

    async requestSync(connectionId, { trigger, psu }) {
      const data: JobData = { connectionId, trigger, ...(psu ? { psu } : {}) };
      // A sync already waiting for this connection makes a second one redundant (queue policy "short").
      await boss.send(SYNC_QUEUE, data, { singletonKey: connectionId });
    },

    reschedule,
  };
}

function localTimeZone(): string {
  return process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}
