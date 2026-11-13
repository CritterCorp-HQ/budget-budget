import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ContainerInfo, DockerOps, ImageDetails } from "./docker.ts";
import type { ImageInfo, UpdateRecord, UpdaterState, UpdaterStatus } from "./types.ts";

export interface UpdaterOptions {
  appService: string;
  updaterService: string;
  dbService: string;
  dbUser: string;
  dbName: string;
  /** Where backups and the updater's state file go (a host bind mount). */
  dataDir: string;
  keepBackups: number;
  /** Set to false for locally built images that aren't in a registry. */
  pull: boolean;
  healthTimeoutMs: number;
  pollIntervalMs: number;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

const MAX_LOG_LINES = 300;
const STATE_FILE = "updater-state.json";

export class Updater {
  readonly #docker: DockerOps;
  readonly #options: UpdaterOptions;
  readonly #now: () => Date;
  readonly #sleep: (ms: number) => Promise<void>;

  #state: UpdaterState = "idle";
  #current: ImageInfo | null = null;
  #available: ImageInfo | null = null;
  #lastCheckedAt: string | null = null;
  #lastError: string | null = null;
  #lastUpdate: UpdateRecord | null = null;
  #log: string[] = [];

  constructor(docker: DockerOps, options: UpdaterOptions) {
    this.#docker = docker;
    this.#options = options;
    this.#now = options.now ?? (() => new Date());
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  status(): UpdaterStatus {
    return {
      state: this.#state,
      current: this.#current,
      available: this.#available,
      lastCheckedAt: this.#lastCheckedAt,
      lastError: this.#lastError,
      lastUpdate: this.#lastUpdate,
      log: [...this.#log],
    };
  }

  get busy(): boolean {
    return this.#state === "checking" || this.#state === "updating";
  }

  /** Restores the last update record and log after the updater itself was replaced. */
  async restore(): Promise<void> {
    try {
      const saved = JSON.parse(await readFile(join(this.#options.dataDir, STATE_FILE), "utf8"));
      this.#lastUpdate = saved.lastUpdate ?? null;
      this.#log = Array.isArray(saved.log) ? saved.log.slice(-MAX_LOG_LINES) : [];
    } catch {
      // First start or unreadable state — start fresh.
    }
  }

  /** Pulls the configured image and compares it with what the app runs. */
  async check(): Promise<UpdaterStatus> {
    this.#assertNotBusy();
    this.#state = "checking";
    try {
      await this.#check();
      this.#state = "idle";
      this.#lastError = null;
    } catch (error) {
      this.#fail(error);
    }
    return this.status();
  }

  /**
   * Starts an update. Throws synchronously if busy; the returned promise settles
   * when the update is done. The HTTP API doesn't wait for it — the app restarts
   * in the middle — and clients poll the status instead.
   */
  startUpdate(): Promise<void> {
    this.#assertNotBusy();
    this.#state = "updating";
    return this.#update();
  }

  async #update(): Promise<void> {
    const record: UpdateRecord = {
      startedAt: this.#now().toISOString(),
      finishedAt: null,
      from: this.#current?.version ?? "unknown",
      to: "unknown",
      backupFile: null,
      ok: null,
      error: null,
    };
    const previous = this.#lastUpdate;
    try {
      const target = await this.#check();
      if (!target) {
        this.#state = "idle";
        return;
      }
      this.#lastUpdate = record;
      record.from = this.#current?.version ?? record.from;
      record.to = target.version;
      this.#info(`Updating ${record.from} → ${record.to}`);

      record.backupFile = await this.#backup(record.from);
      this.#info(`Recreating ${this.#options.appService}`);
      await this.#docker.recreate(this.#options.appService);
      await this.#waitUntilHealthy();

      this.#info("App is healthy, removing unused images");
      await this.#docker.pruneImages().catch((error) => this.#info(`Pruning failed: ${error}`));
      await this.#check({ pull: false });

      record.ok = true;
      record.finishedAt = this.#now().toISOString();
      this.#state = "idle";
      this.#lastError = null;
      this.#info(`Updated to ${record.to}`);
      await this.#persist();
      await this.#updateSelf(target.imageId);
    } catch (error) {
      this.#lastUpdate = record.to === "unknown" && previous ? previous : record;
      record.ok = false;
      record.error = errorMessage(error);
      record.finishedAt = this.#now().toISOString();
      this.#fail(error);
      await this.#persist();
    }
  }

  /** Returns the newer image if there is one. */
  async #check({ pull = this.#options.pull } = {}): Promise<ImageInfo | null> {
    const { appService } = this.#options;
    if (pull) {
      this.#info("Pulling latest image");
      await this.#docker.pull(appService);
    }
    const app = await this.#appContainer();
    const running = await this.#docker.image(app.imageId);
    const latest = await this.#docker.image(app.imageRef);
    this.#current = imageInfo(running);
    this.#available = latest.id === running.id ? null : imageInfo(latest);
    this.#lastCheckedAt = this.#now().toISOString();
    this.#info(
      this.#available
        ? `Update available: ${this.#current.version} → ${this.#available.version}`
        : `Up to date (${this.#current.version})`,
    );
    return this.#available;
  }

  async #backup(version: string): Promise<string> {
    const { dataDir, dbService, dbUser, dbName, keepBackups } = this.#options;
    const backupDir = join(dataDir, "backups");
    await mkdir(backupDir, { recursive: true });
    const stamp = this.#now().toISOString().replace(/[:.]/g, "-");
    const file = `budget-${stamp}-before-${version.replace(/[^\w.-]+/g, "_")}.sql.gz`;
    this.#info(`Backing up database to data/backups/${file}`);
    await this.#docker.dumpDatabase(dbService, dbUser, dbName, join(backupDir, file));

    const backups = (await readdir(backupDir)).filter((f) => f.endsWith(".sql.gz")).sort();
    for (const old of backups.slice(0, Math.max(0, backups.length - keepBackups))) {
      await rm(join(backupDir, old));
    }
    // As seen from the Compose project directory on the host (./data is mounted at dataDir).
    return `data/backups/${file}`;
  }

  async #waitUntilHealthy(): Promise<void> {
    const { healthTimeoutMs, pollIntervalMs } = this.#options;
    const deadline = this.#now().getTime() + healthTimeoutMs;
    this.#info("Waiting for the app to become healthy");
    while (this.#now().getTime() < deadline) {
      const { health } = await this.#appContainer();
      if (health === "healthy") return;
      if (health === "unhealthy") break;
      await this.#sleep(pollIntervalMs);
    }
    throw new Error(
      "The new version did not become healthy. The database backup from before the update is " +
        "kept; see the deployment docs for rolling back.",
    );
  }

  async #updateSelf(imageId: string): Promise<void> {
    const self = await this.#docker.self();
    if (self.imageId === imageId) return;
    this.#info("Updating the updater itself");
    await this.#persist();
    await this.#docker.handOffSelfUpdate(this.#options.updaterService, imageId);
  }

  async #appContainer(): Promise<ContainerInfo> {
    const app = await this.#docker.container(this.#options.appService);
    if (!app) {
      throw new Error(`No container for service "${this.#options.appService}"`);
    }
    return app;
  }

  async #persist(): Promise<void> {
    await mkdir(this.#options.dataDir, { recursive: true });
    await writeFile(
      join(this.#options.dataDir, STATE_FILE),
      JSON.stringify({ lastUpdate: this.#lastUpdate, log: this.#log }, null, 2),
    );
  }

  #assertNotBusy(): void {
    if (this.busy) {
      throw new BusyError(this.#state);
    }
  }

  #fail(error: unknown): void {
    this.#state = "failed";
    this.#lastError = errorMessage(error);
    this.#info(`Error: ${this.#lastError}`);
  }

  #info(message: string): void {
    this.#log.push(`${this.#now().toISOString()} ${message}`);
    if (this.#log.length > MAX_LOG_LINES) {
      this.#log.splice(0, this.#log.length - MAX_LOG_LINES);
    }
  }
}

export class BusyError extends Error {
  constructor(state: UpdaterState) {
    super(`Updater is busy (${state})`);
    this.name = "BusyError";
  }
}

function imageInfo(image: ImageDetails): ImageInfo {
  return {
    imageId: image.id,
    version: image.env.APP_VERSION ?? "unknown",
    createdAt: image.createdAt,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
