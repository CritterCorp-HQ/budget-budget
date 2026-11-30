import { join } from "node:path";
import { DockerCli } from "./docker.ts";
import { exec } from "./exec.ts";
import { createUpdaterServer } from "./server.ts";
import { deriveUpdaterToken } from "./token.ts";
import { Updater } from "./updater.ts";
import { CosignVerifier } from "./verify.ts";

const env = process.env;
const appSecret = env.APP_SECRET;
if (!appSecret || appSecret.length < 32) {
  throw new Error("APP_SECRET (>= 32 characters) is required");
}

const projectMount = env.PROJECT_DIR ?? "/project";
const updater = new Updater(new DockerCli(exec, { projectMount }), {
  appService: env.APP_SERVICE ?? "app",
  updaterService: env.UPDATER_SERVICE ?? "updater",
  dbService: env.DB_SERVICE ?? "db",
  dbUser: env.DB_USER ?? "budget",
  dbName: env.DB_NAME ?? "budget",
  dataDir: env.DATA_DIR ?? "/data",
  envFile: join(projectMount, ".env"),
  keepBackups: Number(env.KEEP_BACKUPS ?? 14),
  pull: env.UPDATER_PULL !== "false",
  // On unless explicitly switched off, which is for forks and locally built images (ADR 0025).
  verifier: env.UPDATER_VERIFY === "false" ? null : new CosignVerifier(exec),
  healthTimeoutMs: Number(env.HEALTH_TIMEOUT_SECONDS ?? 180) * 1000,
  pollIntervalMs: 2000,
});
await updater.restore();

const port = Number(env.PORT ?? 8080);
createUpdaterServer(updater, deriveUpdaterToken(appSecret)).listen(port, () => {
  console.log(`Budget Budget updater listening on :${port}`);
});

// Look for updates regularly so the admin page can show them without a click.
const intervalMinutes = Number(env.UPDATE_CHECK_INTERVAL_MINUTES ?? 60);
const checkQuietly = () => {
  if (!updater.busy) void updater.check();
};
setTimeout(checkQuietly, 10_000);
if (intervalMinutes > 0) setInterval(checkQuietly, intervalMinutes * 60_000);

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => process.exit(0));
}
