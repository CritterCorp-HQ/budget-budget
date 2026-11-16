import { constants } from "node:fs";
import { access, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ContainerInfo, DockerOps, ImageDetails } from "./docker.ts";
import {
  checkMigrationPath,
  type Migration,
  type MigrationCheck,
  parseAppliedMigrations,
} from "./migrations.ts";
import {
  CHANNEL_TAGS,
  changesBetween,
  channelOfImageRef,
  commitOfVersion,
  parseReleaseInfo,
  relation,
  setEnvVar,
  splitImageRef,
} from "./releases.ts";
import {
  type AvailableUpdate,
  CHANNELS,
  type Channel,
  type ImageInfo,
  type ReleaseInfo,
  type UpdateRecord,
  type UpdaterState,
  type UpdaterStatus,
} from "./types.ts";

export interface UpdaterOptions {
  appService: string;
  updaterService: string;
  dbService: string;
  dbUser: string;
  dbName: string;
  /** Where backups and the updater's state file go (a host bind mount). */
  dataDir: string;
  /**
   * The Compose project's `.env` as mounted into the updater. Switching channels pins the
   * installed image there, so a plain `docker compose up -d` keeps running the same version.
   */
  envFile: string;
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
/** The variable compose.yaml takes the image from. */
const IMAGE_VARIABLE = "BUDGET_BUDGET_IMAGE";

interface Rollback {
  imageId: string;
  ref: string;
  /** `.env` before pinning, null if the update doesn't pin. */
  env: string | null;
  /** Applied migrations (raw) before the update. */
  applied: string;
}

/** The result of a check that found something to install. */
interface Target {
  image: AvailableUpdate;
  imageId: string;
  /** Image reference to pin in `.env`; null when following `.env` as it is. */
  pinnedRef: string | null;
}

export class Updater {
  readonly #docker: DockerOps;
  readonly #options: UpdaterOptions;
  readonly #now: () => Date;
  readonly #sleep: (ms: number) => Promise<void>;

  #state: UpdaterState = "idle";
  #current: ImageInfo | null = null;
  #available: AvailableUpdate | null = null;
  #behind: ImageInfo | null = null;
  /** undefined until known: restored from the state file or derived from the image tag. */
  #channel: Channel | null | undefined;
  #envWritable: boolean | null = null;
  readonly #releaseInfos = new Map<string, ReleaseInfo | null>();
  readonly #migrations = new Map<string, Migration[]>();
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
      channel: this.#channel ?? null,
      channelBlocker: this.#envWritable === false ? "env_readonly" : null,
      current: this.#current,
      available: this.#available,
      behind: this.#behind,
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
      if (saved.channel === null || CHANNELS.includes(saved.channel)) this.#channel = saved.channel;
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

  /** Switches the update channel and looks for that channel's newest image. */
  async setChannel(channel: Channel): Promise<UpdaterStatus> {
    this.#assertNotBusy();
    if (!(await this.#checkEnvWritable())) {
      throw new ChannelUnavailableError();
    }
    this.#channel = channel;
    this.#info(`Update channel: ${channel}`);
    await this.#persist();
    return this.check();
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
      rolledBack: false,
    };
    const previous = this.#lastUpdate;
    /** What to go back to if the new version doesn't come up; set once the app is touched. */
    let rollback: Rollback | null = null;
    try {
      const target = await this.#check();
      if (!target) {
        this.#state = "idle";
        return;
      }
      const { problems } = target.image.migrations;
      if (problems.length > 0) {
        // Nothing has been changed yet; the running version stays.
        this.#fail(new Error(`Update blocked, no valid migration path: ${problems.join(" ")}`));
        return;
      }
      this.#lastUpdate = record;
      record.from = this.#current?.version ?? record.from;
      record.to = target.image.version;
      this.#info(`Updating ${record.from} → ${record.to}`);
      const app = await this.#appContainer();
      const previousRef = app.imageRef;

      record.backupFile = await this.#backup(record.from);
      rollback = {
        imageId: app.imageId,
        ref: app.imageRef,
        env: target.pinnedRef ? await readFile(this.#options.envFile, "utf8") : null,
        applied: await this.#appliedMigrations(),
      };
      if (target.pinnedRef) await this.#pin(target.imageId, target.pinnedRef, previousRef);
      this.#info(`Recreating ${this.#options.appService}`);
      await this.#docker.recreate(this.#options.appService);
      await this.#waitUntilHealthy();

      if (target.pinnedRef && previousRef !== target.pinnedRef && !channelOfImageRef(previousRef)) {
        // The old pinned version, so pruning can remove its image.
        await this.#docker
          .removeTag(previousRef)
          .catch((error) => this.#info(`Removing ${previousRef} failed: ${error}`));
      }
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
      if (rollback) {
        const outcome = await this.#rollBack(rollback, record.from);
        record.rolledBack = outcome.rolledBack;
        record.error = `${record.error} ${outcome.message}`;
      }
      record.finishedAt = this.#now().toISOString();
      this.#fail(new Error(record.error));
      await this.#persist();
    }
  }

  /**
   * Goes back to the previous image after a failed update — but only if the database is
   * unchanged. A failing migration changes nothing (the migrator runs all pending migrations in
   * one transaction). Once migrations went through, the old version must not run on the newer
   * schema, and only restoring the backup helps.
   */
  async #rollBack(
    previous: Rollback,
    version: string,
  ): Promise<{ rolledBack: boolean; message: string }> {
    try {
      if ((await this.#appliedMigrations()) !== previous.applied) {
        this.#info("The database was migrated already, not rolling back automatically");
        return {
          rolledBack: false,
          message:
            "The database was migrated already, so the previous version can't run on it: restore " +
            "the backup to roll back (deployment docs).",
        };
      }
      this.#info(`Database unchanged, rolling back to ${version}`);
      if (previous.env !== null) await writeFile(this.#options.envFile, previous.env);
      await this.#docker.tag(previous.imageId, previous.ref);
      await this.#docker.recreate(this.#options.appService);
      await this.#waitUntilHealthy();
      this.#info(`Rolled back to ${version}`);
      await this.#check({ pull: false }).catch(() => {});
      return {
        rolledBack: true,
        message: `Rolled back to ${version} automatically; the database is unchanged.`,
      };
    } catch (error) {
      this.#info(`Rolling back failed: ${errorMessage(error)}`);
      return {
        rolledBack: false,
        message: `Rolling back automatically failed too (${errorMessage(error)}).`,
      };
    }
  }

  async #appliedMigrations(): Promise<string> {
    const { dbService, dbUser, dbName } = this.#options;
    return this.#docker.appliedMigrations(dbService, dbUser, dbName);
  }

  /** Whether the database can be migrated to the image's schema (see migrations.ts). */
  async #migrationCheck(imageId: string): Promise<MigrationCheck> {
    try {
      let target = this.#migrations.get(imageId);
      if (!target) {
        target = JSON.parse(await this.#docker.migrations(imageId)) as Migration[];
        this.#migrations.set(imageId, target);
      }
      return checkMigrationPath(parseAppliedMigrations(await this.#appliedMigrations()), target);
    } catch (error) {
      return {
        pending: [],
        problems: [`Could not check the database migrations: ${errorMessage(error)}`],
      };
    }
  }

  /**
   * Returns the newer image if there is one. With a channel, that is the channel's moving tag
   * (`:latest`, `:beta`, `:edge`); without one, the image reference the app was created from.
   */
  async #check({ pull = this.#options.pull } = {}): Promise<Target | null> {
    const app = await this.#appContainer();
    await this.#checkEnvWritable();
    if (this.#channel === undefined) {
      this.#channel = channelOfImageRef(app.imageRef);
      await this.#persist();
    }
    const channel = this.#envWritable ? (this.#channel ?? null) : null;
    const { repository } = splitImageRef(app.imageRef);
    const ref = channel ? `${repository}:${CHANNEL_TAGS[channel]}` : app.imageRef;
    if (pull) {
      this.#info(`Pulling ${ref}`);
      if (channel) await this.#docker.pullImage(ref);
      else await this.#docker.pull(this.#options.appService);
    }
    const running = await this.#docker.image(app.imageId);
    const latest = await this.#docker.image(ref);
    this.#current = imageInfo(running);
    this.#available = null;
    this.#behind = null;
    this.#lastCheckedAt = this.#now().toISOString();

    if (latest.id === running.id) {
      this.#info(`Up to date (${this.#current.version})`);
      return null;
    }
    const [currentInfo, targetInfo] = await Promise.all([
      this.#releaseInfo(running.id),
      this.#releaseInfo(latest.id),
    ]);
    const currentCommit = currentInfo?.commit ?? commitOfVersion(this.#current.version, targetInfo);
    if (relation(currentCommit, currentInfo, targetInfo) === "older") {
      this.#behind = imageInfo(latest);
      this.#info(
        `Channel ${channel} is at ${this.#behind.version}, older than ${this.#current.version}; ` +
          "waiting for it to catch up",
      );
      return null;
    }
    this.#available = {
      ...imageInfo(latest),
      changes: changesBetween(currentCommit, targetInfo, channel),
      migrations: await this.#migrationCheck(latest.id),
    };
    this.#info(`Update available: ${this.#current.version} → ${this.#available.version}`);
    for (const problem of this.#available.migrations.problems) {
      this.#info(`Migration path: ${problem}`);
    }
    return {
      image: this.#available,
      imageId: latest.id,
      pinnedRef: channel ? `${repository}:${targetInfo?.imageTag ?? CHANNEL_TAGS[channel]}` : null,
    };
  }

  /** Tags the new image with its exact version and points `.env` at it. */
  async #pin(imageId: string, ref: string, previousRef: string): Promise<void> {
    const { envFile } = this.#options;
    await this.#docker.tag(imageId, ref);
    const content = await readFile(envFile, "utf8").catch(() => "");
    await writeFile(envFile, setEnvVar(content, IMAGE_VARIABLE, ref));
    this.#info(`Set ${IMAGE_VARIABLE}=${ref} in .env (was ${previousRef})`);
  }

  async #checkEnvWritable(): Promise<boolean> {
    this.#envWritable = await access(this.#options.envFile, constants.W_OK).then(
      () => true,
      () => false,
    );
    return this.#envWritable;
  }

  async #releaseInfo(imageId: string): Promise<ReleaseInfo | null> {
    if (!this.#releaseInfos.has(imageId)) {
      const json = await this.#docker.releaseInfo(imageId).catch(() => null);
      this.#releaseInfos.set(imageId, parseReleaseInfo(json));
    }
    return this.#releaseInfos.get(imageId) ?? null;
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
      JSON.stringify(
        { channel: this.#channel ?? null, lastUpdate: this.#lastUpdate, log: this.#log },
        null,
        2,
      ),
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

export class ChannelUnavailableError extends Error {
  constructor() {
    super(
      "The update channel can't be changed: .env is read-only for the updater. " +
        "Mount the project directory writable (`.:/project` in compose.yaml).",
    );
    this.name = "ChannelUnavailableError";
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
