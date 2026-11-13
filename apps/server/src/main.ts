import { deriveUpdaterToken } from "@budget-budget/updater";
import { serve } from "@hono/node-server";
import pino from "pino";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createDatabase } from "./db/client.ts";
import { runMigrations } from "./db/migrate.ts";
import { UpdaterClient } from "./system/updater-client.ts";

const config = loadConfig();
const log = pino({ level: config.LOG_LEVEL });

const { db, close } = createDatabase(config.DATABASE_URL);
await runMigrations(db);
log.info("database migrated");

const updater = config.UPDATER_URL
  ? new UpdaterClient(config.UPDATER_URL, deriveUpdaterToken(config.APP_SECRET))
  : undefined;
const app = createApp({ db, version: config.APP_VERSION, webDist: config.WEB_DIST, updater });
const server = serve({ fetch: app.fetch, port: config.PORT }, ({ port }) => {
  log.info(
    { port, url: config.APP_URL, version: config.APP_VERSION },
    "Budget Budget is listening",
  );
});

async function shutdown(signal: string) {
  log.info({ signal }, "shutting down");
  server.close();
  await close();
  process.exit(0);
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
