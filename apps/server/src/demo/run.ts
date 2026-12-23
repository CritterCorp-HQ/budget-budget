/**
 * `pnpm demo`: a complete local instance with demo data, one per checkout or worktree
 * (docs/development.md#demo-instance). Needs PostgreSQL's server binaries (`initdb`, `pg_ctl`),
 * no Docker: the database cluster lives in `.local/demo/postgres`.
 *
 *   pnpm demo           start (creates and seeds the database on the first run)
 *   pnpm demo --reset   throw the data away, seed afresh (relative to today) and start
 *   pnpm demo --stop    stop a database that was left running
 *
 * Each worktree gets its own ports and host name (`<worktree>.localhost`), so several demos run
 * side by side and their login cookies don't overwrite each other.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { count } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { createApp } from "../app.ts";
import { createAuth } from "../auth/auth.ts";
import { drizzleOptions } from "../db/client.ts";
import { runMigrations } from "../db/migrate.ts";
import { users } from "../db/schema.ts";
import { localToday } from "../lib/clock.ts";
import { SecretBox } from "../lib/secret-box.ts";
import { DEMO_LOGIN, demoDataset } from "./dataset.ts";
import { seedPriceIndex } from "./inflation.ts";
import { InProcessClient, seedDemo } from "./seed.ts";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const stateDir = join(root, ".local", "demo");
const dataDir = join(stateDir, "postgres");
const configFile = join(stateDir, "config.json");
const pidFile = join(stateDir, "run.pid");
const DB_USER = "budget";
const DB_NAME = "budget";

interface DemoConfig {
  host: string;
  ports: { db: number; server: number; web: number };
  secret: string;
}

const args = new Set(process.argv.slice(2));
const say = (message: string) => console.log(`demo │ ${message}`);

function fail(message: string): never {
  console.error(`demo │ ${message}`);
  process.exit(1);
}

// --- PostgreSQL --------------------------------------------------------------------------------

/** Where `initdb` and `pg_ctl` are: `PG_BIN`, `pg_config` on the PATH, or the usual installs. */
function findPgBin(): string {
  // Client-only installs (Homebrew's libpq) have pg_config and initdb, but no server.
  const has = (dir: string) =>
    ["postgres", "pg_ctl", "initdb"].every((tool) => existsSync(join(dir, tool)));
  const candidates = [process.env.PG_BIN];
  try {
    candidates.push(execFileSync("pg_config", ["--bindir"], { encoding: "utf8" }).trim());
  } catch {
    // not on the PATH
  }
  for (const version of [18, 17, 16]) {
    candidates.push(
      `/opt/homebrew/opt/postgresql@${version}/bin`,
      `/usr/local/opt/postgresql@${version}/bin`,
      `/usr/lib/postgresql/${version}/bin`,
    );
  }
  const found = candidates.find((dir): dir is string => !!dir && has(dir));
  if (!found) {
    fail(
      "PostgreSQL server binaries not found. Install them (macOS: `brew install postgresql@18`, " +
        "Debian/Ubuntu: `apt install postgresql-18`) or point PG_BIN at the directory with pg_ctl.",
    );
  }
  return found;
}

function pg(bin: string, tool: string, toolArgs: string[]): string {
  try {
    return execFileSync(join(bin, tool), toolArgs, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const { stderr } = error as { stderr?: string };
    throw new Error(`${tool} failed: ${stderr?.trim() || String(error)}`);
  }
}

function pgRunning(bin: string): boolean {
  if (!existsSync(join(dataDir, "PG_VERSION"))) return false;
  try {
    pg(bin, "pg_ctl", ["status", "-D", dataDir]);
    return true;
  } catch {
    return false;
  }
}

function initCluster(bin: string) {
  mkdirSync(stateDir, { recursive: true });
  const base = ["-D", dataDir, "-U", DB_USER, "--auth=trust", "--encoding=UTF8"];
  try {
    pg(bin, "initdb", [...base, "--locale=en_US.UTF-8"]);
  } catch {
    rmSync(dataDir, { recursive: true, force: true });
    pg(bin, "initdb", [...base, "--no-locale"]);
  }
  // Local and throwaway (a reset re-creates it): TCP on loopback only, no durability on crashes.
  writeFileSync(
    join(dataDir, "postgresql.conf"),
    `${readFileSync(join(dataDir, "postgresql.conf"), "utf8")}
# pnpm demo
listen_addresses = '127.0.0.1'
unix_socket_directories = ''
fsync = off
synchronous_commit = off
full_page_writes = off
client_min_messages = warning
`,
  );
}

function startPg(bin: string, port: number) {
  pg(bin, "pg_ctl", [
    "start",
    "-D",
    dataDir,
    "-w",
    "-l",
    join(stateDir, "postgres.log"),
    "-o",
    `-p ${port}`,
  ]);
}

function stopPg(bin: string) {
  if (!pgRunning(bin)) return;
  pg(bin, "pg_ctl", ["stop", "-D", dataDir, "-m", "fast", "-w"]);
}

// --- Ports and host ----------------------------------------------------------------------------

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer()
      .once("error", () => resolve(false))
      .once("listening", () => server.close(() => resolve(true)))
      .listen(port, "127.0.0.1");
  });
}

async function freePort(preferred: number): Promise<number> {
  for (let port = preferred; port < preferred + 200; port++) {
    if (await portFree(port)) return port;
  }
  fail(`no free port near ${preferred}`);
}

/** Stable per worktree: derived from the checkout's path, moved only when taken. */
async function loadConfig(dbRunning: boolean): Promise<DemoConfig> {
  const saved: DemoConfig | undefined = existsSync(configFile)
    ? JSON.parse(readFileSync(configFile, "utf8"))
    : undefined;
  let hash = 0;
  for (const char of root) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const offset = 100 + (hash % 800);
  const slug =
    basename(root)
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "demo";
  const wanted = saved?.ports ?? {
    db: 54_000 + offset,
    server: 3_000 + offset,
    web: 4_000 + offset,
  };
  const config: DemoConfig = {
    host: saved?.host ?? `${slug}.localhost`,
    ports: {
      // A database still running from an earlier start keeps its port.
      db: dbRunning ? wanted.db : await freePort(wanted.db),
      server: await freePort(wanted.server),
      web: await freePort(wanted.web),
    },
    secret: saved?.secret ?? randomBytes(32).toString("base64"),
  };
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);
  return config;
}

// --- Seeding -----------------------------------------------------------------------------------

async function prepareDatabase(config: DemoConfig, appUrl: string): Promise<string> {
  const admin = postgres({
    host: "127.0.0.1",
    port: config.ports.db,
    user: DB_USER,
    database: "postgres",
    onnotice: () => {},
  });
  const [exists] = await admin`select 1 from pg_database where datname = ${DB_NAME}`;
  if (!exists) await admin.unsafe(`create database ${DB_NAME}`);
  await admin.end();

  const url = `postgres://${DB_USER}@127.0.0.1:${config.ports.db}/${DB_NAME}`;
  const sql = postgres(url, { max: 4, onnotice: () => {} });
  const db = drizzle(sql, drizzleOptions);
  try {
    await runMigrations(db);
    const [row] = await db.select({ n: count() }).from(users);
    if ((row?.n ?? 0) > 0) return url;

    const today = localToday();
    say(`seeding demo data up to ${today} (takes a minute)…`);
    const started = Date.now();
    const setupToken = randomBytes(32).toString("hex");
    const auth = createAuth({ setupToken, db, secret: config.secret, baseURL: appUrl });
    const app = createApp({
      db,
      auth,
      appUrl,
      version: "demo",
      secrets: new SecretBox(config.secret),
      fetch: async () => {
        throw new Error("the demo seed makes no outgoing requests");
      },
    });
    const summary = await seedDemo({
      setupToken,
      db,
      client: () => new InProcessClient(app, appUrl),
      dataset: demoDataset({ today }),
      today,
      log: say,
    });
    await seedPriceIndex(db, today);
    say(
      `seeded ${summary.transactions} transactions in ${summary.workspaces} workspaces ` +
        `(${summary.toReview} to review) in ${Math.round((Date.now() - started) / 1000)} s`,
    );
    return url;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

// --- Processes ---------------------------------------------------------------------------------

const children: ChildProcess[] = [];
let stopping = false;

function run(name: string, command: string, commandArgs: string[], cwd: string, env: object) {
  const child = spawn(command, commandArgs, {
    cwd,
    env: { ...process.env, FORCE_COLOR: "1", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const label = name.padEnd(4);
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on("line", (line) => console.log(`${label} │ ${line}`));
  }
  child.on("exit", (code) => {
    if (stopping) return;
    say(`${name} exited (${code ?? "signal"}), stopping`);
    void shutdown(1);
  });
  children.push(child);
}

async function waitFor(url: string) {
  for (let i = 0; i < 300; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  fail(`${url} did not come up`);
}

let pgBin = "";

async function shutdown(code: number) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  await Promise.all(
    children.map(
      (child) =>
        new Promise((resolve) => {
          if (child.exitCode !== null) resolve(null);
          else child.once("exit", resolve);
        }),
    ),
  );
  stopPg(pgBin);
  rmSync(pidFile, { force: true });
  say("stopped");
  process.exit(code);
}

function alreadyRunning(): number | undefined {
  if (!existsSync(pidFile)) return undefined;
  const pid = Number(readFileSync(pidFile, "utf8"));
  try {
    process.kill(pid, 0);
    return pid;
  } catch {
    return undefined;
  }
}

// --- Main --------------------------------------------------------------------------------------

pgBin = findPgBin();
const running = alreadyRunning();

if (args.has("--stop")) {
  if (running) fail(`the demo is running (pid ${running}); stop it with Ctrl+C in its terminal`);
  stopPg(pgBin);
  say("database stopped");
  process.exit(0);
}
if (running) fail(`the demo already runs in this checkout (pid ${running})`);

if (args.has("--reset")) {
  stopPg(pgBin);
  rmSync(dataDir, { recursive: true, force: true });
  say("demo data removed");
}

if (!existsSync(join(dataDir, "PG_VERSION"))) {
  say("creating the database cluster");
  initCluster(pgBin);
}
const dbRunning = pgRunning(pgBin);
const config = await loadConfig(dbRunning);
const appUrl = `http://${config.host}:${config.ports.web}`;
writeFileSync(pidFile, String(process.pid));
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.once(signal, () => void shutdown(0));
}

try {
  if (!dbRunning) startPg(pgBin, config.ports.db);
  const databaseUrl = await prepareDatabase(config, appUrl);
  const serverUrl = `http://127.0.0.1:${config.ports.server}`;
  run("api", process.execPath, ["--watch", "src/main.ts"], join(root, "apps/server"), {
    DATABASE_URL: databaseUrl,
    APP_URL: appUrl,
    PORT: String(config.ports.server),
    APP_SECRET: config.secret,
    APP_VERSION: "demo",
    PASSWORD_BREACH_CHECK: "false",
    INFLATION_DATA_FETCH: "false",
    BACKGROUND_JOBS: "false",
    LOG_LEVEL: process.env.DEMO_LOG_LEVEL ?? "warn",
    UPDATER_URL: "",
  });
  // The web app only after the API answers, so an open tab doesn't fill the log with proxy errors.
  await waitFor(`${serverUrl}/api/health`);
  run(
    "web",
    process.execPath,
    [
      join(root, "apps/web/node_modules/vite/bin/vite.js"),
      "--port",
      String(config.ports.web),
      "--strictPort",
      "--host",
      "127.0.0.1",
      "--clearScreen",
      "false",
      "--logLevel",
      "warn",
    ],
    join(root, "apps/web"),
    { BB_API_TARGET: serverUrl, BB_APP_URL: appUrl },
  );
  await waitFor(`http://127.0.0.1:${config.ports.web}/`);
  console.log(`
  Budget Budget demo is running

    ${appUrl}

    Login     ${DEMO_LOGIN.email} / ${DEMO_LOGIN.password}
    Partner   sam@example.com / ${DEMO_LOGIN.password}
    Data      .local/demo (pnpm demo --reset seeds afresh)

  Ctrl+C stops server, web app and database.
`);
} catch (error) {
  console.error(error);
  await shutdown(1);
}
