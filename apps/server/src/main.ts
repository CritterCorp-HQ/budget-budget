import { deriveUpdaterToken } from "@budget-budget/updater";
import { serve } from "@hono/node-server";
import pino from "pino";
import { createApp } from "./app.ts";
import { createAuth } from "./auth/auth.ts";
import { newInvitationToken } from "./auth/invitations.ts";
import { backfillReadableMemos } from "./bank/backfill.ts";
import { createInProcessImporter, type Importer } from "./bank/importer.ts";
import { createScheduler } from "./bank/scheduler.ts";
import { loadConfig } from "./config.ts";
import { createDatabase } from "./db/client.ts";
import { runMigrations } from "./db/migrate.ts";
import { users } from "./db/schema.ts";
import {
  disabledInflationRunner,
  inProcessInflationRunner,
  pgBossInflationRunner,
} from "./inflation/runner.ts";
import { createBackgroundJobs } from "./jobs.ts";
import { trustedProxies } from "./lib/client-ip.ts";
import { localToday } from "./lib/clock.ts";
import { appOrigin } from "./lib/csrf.ts";
import { SecretBox } from "./lib/secret-box.ts";
import { materializeAll } from "./scheduled/materialize.ts";
import { UpdaterClient } from "./system/updater-client.ts";

const config = loadConfig();
const log = pino({ level: config.LOG_LEVEL });

const { db, close } = createDatabase(config.DATABASE_URL);
await runMigrations(db);
log.info("database migrated");
log.info(
  { origin: appOrigin(config.APP_URL) },
  "state-changing requests are only accepted from this origin (APP_URL)",
);
try {
  const updated = await backfillReadableMemos(db);
  log.info({ updated }, "readable bank texts backfilled");
} catch (error) {
  // Cosmetic: the app must start regardless; the next start retries.
  log.error({ error }, "readable bank texts backfill failed");
}

// Occurrences that came due while the server was off (ADR 0013).
await materializeAll(db, localToday, log);

const updater = config.UPDATER_URL
  ? new UpdaterClient(config.UPDATER_URL, deriveUpdaterToken(config.APP_SECRET))
  : undefined;
const [existing] = await db.select({ id: users.id }).from(users).limit(1);
const setupToken = existing ? undefined : (config.SETUP_TOKEN ?? newInvitationToken().token);
if (setupToken && !config.SETUP_TOKEN) {
  // Always visible, even with a restrictive LOG_LEVEL.
  console.info("First-run setup token:", setupToken);
}
const auth = createAuth({
  setupToken,
  db,
  secret: config.APP_SECRET,
  baseURL: config.APP_URL,
  breachCheck: config.PASSWORD_BREACH_CHECK
    ? {
        fetch: globalThis.fetch,
        onError: (error) => log.warn({ error }, "breached-password check unavailable, allowing"),
      }
    : undefined,
});
const secrets = new SecretBox(config.APP_SECRET);
const scheduler = createScheduler(
  { db, secrets, fetch: globalThis.fetch, appUrl: config.APP_URL, log },
  { databaseUrl: config.DATABASE_URL },
);
// The budget must stay usable even if the scheduler can't start: then "Sync now" and
// renewals still sync in-process, only scheduled syncs are missing (and the log says why).
let importer: Importer = scheduler;
let schedulerRunning = false;
try {
  await scheduler.start();
  schedulerRunning = true;
  log.info("bank sync scheduler started");
} catch (error) {
  log.error({ error }, "bank sync scheduler failed to start; scheduled syncs are disabled");
  // Without the daily pg-boss job an in-process timer enters the due scheduled transactions.
  setInterval(() => void materializeAll(db, localToday, log), 60 * 60 * 1000).unref();
  importer = createInProcessImporter({
    db,
    secrets,
    fetch: globalThis.fetch,
    appUrl: config.APP_URL,
    log,
  });
}

// Price indexes for the inflation comparison (ADR 0102): weekly, and when a region is chosen.
const jobs = createBackgroundJobs(config, log);
const fetchDeps = { db, fetch: globalThis.fetch, today: localToday };
const inflation = config.INFLATION_DATA_FETCH
  ? await jobs.register(
      "inflation",
      (boss) => pgBossInflationRunner(boss, fetchDeps, { log }),
      (scheduled, onStop) => {
        const runner = inProcessInflationRunner(fetchDeps, { log });
        onStop(runner.stop);
        if (scheduled) {
          void runner.refreshDue(false);
          const timer = setInterval(() => void runner.refreshDue(true), 7 * 24 * 60 * 60 * 1000);
          timer.unref();
          onStop(() => clearInterval(timer));
        }
        return runner;
      },
    )
  : disabledInflationRunner;

const app = createApp({
  db,
  auth,
  appUrl: config.APP_URL,
  version: config.APP_VERSION,
  webDist: config.WEB_DIST,
  updater,
  secrets,
  fetch: globalThis.fetch,
  importer,
  proxies: trustedProxies(config.TRUSTED_PROXIES),
  log,
  inflation,
});
const server = serve({ fetch: app.fetch, port: config.PORT }, ({ port }) => {
  log.info(
    { port, url: config.APP_URL, version: config.APP_VERSION },
    "Budget Budget is listening",
  );
});

async function shutdown(signal: string) {
  log.info({ signal }, "shutting down");
  server.close();
  await jobs.stop();
  if (schedulerRunning) await scheduler.stop();
  await close();
  process.exit(0);
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
