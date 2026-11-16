import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { ContainerInfo, DockerOps } from "./docker.ts";
import type { AppliedMigration, Migration } from "./migrations.ts";
import type { ReleaseInfo } from "./types.ts";
import { BusyError, ChannelUnavailableError, Updater, type UpdaterOptions } from "./updater.ts";

const BASE_MIGRATIONS: Migration[] = [{ tag: "0000_init", when: 100, hash: "h0" }];
const NEW_MIGRATION: Migration = { tag: "0001_next", when: 200, hash: "h1" };

const REPO = "ghcr.io/frdnspnzr/budget-budget";
const REF = `${REPO}:edge`;

/** A tiny in-memory Docker: images by id, local tags, a registry, an app and an updater. */
class FakeDocker implements DockerOps {
  /** Image id → APP_VERSION. */
  images = new Map([["sha256:old", "main@old"]]);
  /** Image id → baked release info. */
  infos = new Map<string, ReleaseInfo>();
  /** Local tags: ref → image id. */
  local = new Map([[REF, "sha256:old"]]);
  /** What the registry would deliver on pull: ref → image id. */
  remote = new Map([[REF, "sha256:old"]]);
  app = { imageId: "sha256:old", imageRef: REF, health: "healthy" as string | null };
  selfImageId = "sha256:old";
  /** Where recreate() reads BUDGET_BUDGET_IMAGE from, like Compose. */
  envFile: string | null = null;
  /** Health states the app goes through after each recreate. */
  healthAfterRecreate = ["starting", "healthy"];
  /** Migrations per image id; images not listed have BASE_MIGRATIONS. */
  migrationsOf = new Map<string, Migration[]>();
  /** drizzle.__drizzle_migrations; recreate() applies the new image's migrations. */
  applied: AppliedMigration[] = BASE_MIGRATIONS.map((m) => ({ hash: m.hash, createdAt: m.when }));
  /** Whether migrations fail on start (the migrator's transaction leaves the database as is). */
  migrationsFail = false;
  #pendingHealth: string[] = [];
  calls: string[] = [];

  async pull() {
    this.calls.push("pull");
    this.#fetch(this.app.imageRef);
  }
  async pullImage(ref: string) {
    this.calls.push(`pull ${ref}`);
    this.#fetch(ref);
  }
  async tag(source: string, target: string) {
    this.calls.push(`tag ${target}`);
    this.local.set(target, source);
  }
  async removeTag(ref: string) {
    this.calls.push(`untag ${ref}`);
    this.local.delete(ref);
  }
  async releaseInfo(imageId: string) {
    const info = this.infos.get(imageId);
    return info ? JSON.stringify(info) : null;
  }
  async migrations(imageId: string) {
    return JSON.stringify(this.migrationsOf.get(imageId) ?? BASE_MIGRATIONS);
  }
  async appliedMigrations() {
    return this.applied.map((m) => `${m.hash}|${m.createdAt}`).join("\n");
  }
  async container(): Promise<ContainerInfo> {
    const next = this.#pendingHealth.shift();
    if (next) this.app.health = next;
    return {
      id: "app",
      imageId: this.app.imageId,
      imageRef: this.app.imageRef,
      env: {},
      health: this.app.health,
      labels: {},
    };
  }
  async self(): Promise<ContainerInfo> {
    return {
      id: "self",
      imageId: this.selfImageId,
      imageRef: REF,
      env: {},
      health: null,
      labels: {},
    };
  }
  async image(ref: string) {
    const id = this.local.get(ref) ?? (this.images.has(ref) ? ref : undefined);
    if (!id) throw new Error(`No such image: ${ref}`);
    return {
      id,
      env: { APP_VERSION: this.images.get(id) ?? "?" },
      createdAt: "2026-11-13T00:00:00Z",
    };
  }
  async dumpDatabase(_service: string, _user: string, _db: string, file: string) {
    this.calls.push("dump");
    await writeFile(file, "dump");
  }
  async recreate() {
    this.calls.push("recreate");
    const env = this.envFile ? await readFile(this.envFile, "utf8") : "";
    const ref = /^BUDGET_BUDGET_IMAGE=(.*)$/m.exec(env)?.[1] ?? this.app.imageRef;
    const imageId = this.local.get(ref);
    if (!imageId) throw new Error(`No such image: ${ref}`);
    this.app = { imageId, imageRef: ref, health: null };
    if (!this.migrationsFail) {
      const known = new Set(this.applied.map((m) => m.createdAt));
      for (const m of this.migrationsOf.get(imageId) ?? BASE_MIGRATIONS) {
        if (!known.has(m.when)) this.applied.push({ hash: m.hash, createdAt: m.when });
      }
    }
    this.#pendingHealth = [...this.healthAfterRecreate];
  }
  async pruneImages() {
    this.calls.push("prune");
  }
  async handOffSelfUpdate(service: string, imageId: string) {
    this.calls.push(`handoff ${service} ${imageId}`);
  }

  /** Publishes a new image under `ref` (default: the app's tag). */
  publish(id: string, version: string, ref = REF, info?: ReleaseInfo) {
    this.images.set(id, version);
    this.remote.set(ref, id);
    if (info) this.infos.set(id, info);
  }

  #fetch(ref: string) {
    const id = this.remote.get(ref);
    if (!id) throw new Error(`manifest unknown: ${ref}`);
    this.local.set(ref, id);
  }
}

let docker: FakeDocker;
let options: UpdaterOptions;

beforeEach(async () => {
  docker = new FakeDocker();
  options = {
    appService: "app",
    updaterService: "updater",
    dbService: "db",
    dbUser: "budget",
    dbName: "budget",
    dataDir: await mkdtemp(join(tmpdir(), "updater-")),
    // Missing, so not writable: the updater follows the image tag as it is (no channels).
    envFile: "/nonexistent/.env",
    keepBackups: 2,
    pull: true,
    healthTimeoutMs: 60_000,
    pollIntervalMs: 1,
    sleep: async () => {},
    // Every call advances the clock by a second, so backups get distinct names.
    now: (() => {
      let t = Date.parse("2026-11-13T12:00:00Z");
      return () => {
        t += 1000;
        return new Date(t);
      };
    })(),
  };
});

describe("Updater", () => {
  it("reports up to date when the registry has nothing new", async () => {
    const status = await new Updater(docker, options).check();
    expect(status.state).toBe("idle");
    expect(status.current?.version).toBe("main@old");
    expect(status.available).toBeNull();
  });

  it("finds a newer image", async () => {
    docker.publish("sha256:new", "main@new");
    const status = await new Updater(docker, options).check();
    expect(status.available?.version).toBe("main@new");
  });

  it("backs up, recreates the app, waits for health and then updates itself", async () => {
    docker.publish("sha256:new", "main@new");
    const updater = new Updater(docker, options);

    await updater.startUpdate();

    const status = updater.status();
    expect(status.state).toBe("idle");
    expect(status.current?.version).toBe("main@new");
    expect(status.available).toBeNull();
    expect(status.lastUpdate).toMatchObject({ from: "main@old", to: "main@new", ok: true });
    expect(docker.calls).toEqual([
      "pull",
      "dump",
      "recreate",
      "prune",
      "handoff updater sha256:new",
    ]);
    expect(await readdir(join(options.dataDir, "backups"))).toHaveLength(1);
  });

  it("keeps only the newest backups", async () => {
    const updater = new Updater(docker, options);
    for (const [id, version] of [
      ["sha256:a", "a"],
      ["sha256:b", "b"],
      ["sha256:c", "c"],
    ] as const) {
      docker.publish(id, version);
      await updater.startUpdate();
    }
    const backups = await readdir(join(options.dataDir, "backups"));
    expect(backups).toHaveLength(2);
    expect(backups.some((f) => f.includes("before-a"))).toBe(true);
    expect(backups.some((f) => f.includes("before-b"))).toBe(true);
  });

  it("fails without pruning or self-update when the new app is unhealthy", async () => {
    docker.publish("sha256:new", "main@new");
    // Migrated, so no automatic rollback.
    docker.migrationsOf.set("sha256:new", [...BASE_MIGRATIONS, NEW_MIGRATION]);
    docker.healthAfterRecreate = ["unhealthy"];
    const updater = new Updater(docker, options);

    await updater.startUpdate();

    const status = updater.status();
    expect(status.state).toBe("failed");
    expect(status.lastUpdate).toMatchObject({ ok: false, to: "main@new" });
    expect(status.lastUpdate?.backupFile).toMatch(
      /^data\/backups\/budget-.*before-main_old\.sql\.gz$/,
    );
    expect(status.lastUpdate?.error).toMatch(/restore the backup/);
    expect(docker.app.imageId).toBe("sha256:new");
    expect(docker.calls).toEqual(["pull", "dump", "recreate"]);
  });

  it("does nothing when already up to date", async () => {
    const updater = new Updater(docker, options);
    await updater.startUpdate();
    expect(updater.status().state).toBe("idle");
    expect(updater.status().lastUpdate).toBeNull();
    expect(docker.calls).toEqual(["pull"]);
  });

  it("refuses to run two operations at once", async () => {
    docker.publish("sha256:new", "main@new");
    const updater = new Updater(docker, options);
    const running = updater.startUpdate();
    expect(() => updater.startUpdate()).toThrow(BusyError);
    await running;
  });

  it("restores the last update after being replaced", async () => {
    docker.publish("sha256:new", "main@new");
    await new Updater(docker, options).startUpdate();

    const replacement = new Updater(docker, options);
    await replacement.restore();
    expect(replacement.status().lastUpdate).toMatchObject({ to: "main@new", ok: true });
    expect(replacement.status().log.at(-1)).toContain("Updating the updater itself");
    expect(
      JSON.parse(await readFile(join(options.dataDir, "updater-state.json"), "utf8")),
    ).toBeTruthy();
  });

  it("blocks an update without a valid migration path and changes nothing", async () => {
    docker.publish("sha256:new", "main@new");
    // The new image doesn't know a migration the database has: an older or divergent build.
    docker.applied.push({ hash: "hx", createdAt: 150 });
    const updater = new Updater(docker, options);

    const checked = await updater.check();
    expect(checked.available?.migrations.problems).toHaveLength(1);

    await updater.startUpdate();
    expect(updater.status().state).toBe("failed");
    expect(updater.status().lastError).toMatch(/no valid migration path/);
    expect(updater.status().lastUpdate).toBeNull();
    expect(docker.calls).toEqual(["pull", "pull"]);
  });

  it("lists the pending migrations of an update", async () => {
    docker.publish("sha256:new", "main@new");
    docker.migrationsOf.set("sha256:new", [...BASE_MIGRATIONS, NEW_MIGRATION]);
    const status = await new Updater(docker, options).check();
    expect(status.available?.migrations).toEqual({ pending: ["0001_next"], problems: [] });
  });

  it("rolls back to the previous image when the new one fails and the database is unchanged", async () => {
    docker.publish("sha256:new", "main@new");
    docker.migrationsOf.set("sha256:new", [...BASE_MIGRATIONS, NEW_MIGRATION]);
    docker.migrationsFail = true;
    docker.healthAfterRecreate = ["unhealthy"];
    const updater = new Updater(docker, options);

    // The previous version comes up healthy again.
    const recreate = docker.recreate.bind(docker);
    docker.recreate = async () => {
      await recreate();
      docker.healthAfterRecreate = ["healthy"];
    };
    await updater.startUpdate();

    const status = updater.status();
    expect(status.state).toBe("failed");
    expect(status.lastUpdate).toMatchObject({ ok: false, rolledBack: true });
    expect(status.lastUpdate?.error).toMatch(/Rolled back to main@old/);
    expect(docker.app.imageId).toBe("sha256:old");
    expect(docker.calls).toEqual(["pull", "dump", "recreate", `tag ${REF}`, "recreate"]);
  });

  it("skips pulling for locally built images", async () => {
    await new Updater(docker, { ...options, pull: false }).check();
    expect(docker.calls).toEqual([]);
  });
});

/** Release info of a build at `history[0]`; history is newest first. */
function info(
  version: string,
  imageTag: string,
  history: string[],
  releases: { tag: string; commit: string; prerelease?: boolean }[] = [],
): ReleaseInfo {
  return {
    repository: "frdnspnzr/budget-budget",
    version,
    commit: history[0] ?? "",
    imageTag,
    history: history.map((sha) => ({
      sha,
      date: "2026-11-13T00:00:00Z",
      subject: `Change ${sha}`,
    })),
    releases: releases.map((r) => ({
      tag: r.tag,
      name: r.tag,
      prerelease: r.prerelease ?? false,
      publishedAt: "2026-11-13T00:00:00Z",
      commit: r.commit,
      body: `Notes for ${r.tag}`,
    })),
  };
}

describe("Updater with channels", () => {
  let envFile: string;

  beforeEach(async () => {
    envFile = join(options.dataDir, "project.env");
    await writeFile(envFile, "APP_URL=http://localhost\n");
    options = { ...options, envFile };
    docker.envFile = envFile;
    // The running dev build knows its history: c2 ← c1 ← c0.
    docker.infos.set("sha256:old", info("main@c2", "sha-c2", ["c2", "c1", "c0"]));
  });

  it("derives the channel from the image tag", async () => {
    const status = await new Updater(docker, options).check();
    expect(status.channel).toBe("dev");
    expect(status.channelBlocker).toBeNull();
  });

  it("can't switch channels while .env is read-only", async () => {
    const updater = new Updater(docker, { ...options, envFile: "/nonexistent/.env" });
    await expect(updater.setChannel("stable")).rejects.toThrow(ChannelUnavailableError);
    expect((await updater.check()).channelBlocker).toBe("env_readonly");
  });

  it("lists the commits since the running build on the dev channel", async () => {
    docker.publish("sha256:new", "main@c4", REF, info("main@c4", "sha-c4", ["c4", "c3", "c2"]));
    const status = await new Updater(docker, options).check();
    expect(status.available?.version).toBe("main@c4");
    expect(status.available?.changes.commits.map((c) => c.sha)).toEqual(["c4", "c3"]);
    expect(docker.calls).toEqual([`pull ${REF}`]);
  });

  it("waits when the new channel is behind the running version", async () => {
    docker.publish(
      "sha256:stable",
      "v0.1.0",
      `${REPO}:latest`,
      info("v0.1.0", "0.1.0", ["c1", "c0"], [{ tag: "v0.1.0", commit: "c1" }]),
    );
    const updater = new Updater(docker, options);
    const status = await updater.setChannel("stable");
    expect(status.channel).toBe("stable");
    expect(status.available).toBeNull();
    expect(status.behind?.version).toBe("v0.1.0");
    await updater.startUpdate();
    expect(docker.calls).not.toContain("recreate");
  });

  it("pins the installed release in .env and drops the previous pin later", async () => {
    docker.publish(
      "sha256:v2",
      "v0.2.0",
      `${REPO}:latest`,
      info(
        "v0.2.0",
        "0.2.0",
        ["c4", "c3", "c2"],
        [
          { tag: "v0.2.0", commit: "c4" },
          { tag: "v0.2.0-beta.1", commit: "c3", prerelease: true },
          { tag: "v0.1.0", commit: "c1" },
        ],
      ),
    );
    const updater = new Updater(docker, options);
    const status = await updater.setChannel("stable");
    // Stable lists stable releases only.
    expect(status.available?.changes.releases.map((r) => r.tag)).toEqual(["v0.2.0"]);

    await updater.startUpdate();
    expect(updater.status().lastUpdate).toMatchObject({ from: "main@old", to: "v0.2.0", ok: true });
    expect(await readFile(envFile, "utf8")).toContain(`BUDGET_BUDGET_IMAGE=${REPO}:0.2.0`);
    expect(docker.app.imageRef).toBe(`${REPO}:0.2.0`);
    // The previous tag was the channel tag :edge, which stays.
    expect(docker.calls).not.toContain(`untag ${REF}`);

    docker.calls = [];
    docker.publish(
      "sha256:v3",
      "v0.3.0",
      `${REPO}:latest`,
      info("v0.3.0", "0.3.0", ["c5", "c4"], [{ tag: "v0.3.0", commit: "c5" }]),
    );
    await updater.startUpdate();
    expect(docker.calls).toEqual([
      `pull ${REPO}:latest`,
      "dump",
      `tag ${REPO}:0.3.0`,
      "recreate",
      `untag ${REPO}:0.2.0`,
      "prune",
      "handoff updater sha256:v3",
    ]);
    expect(await readFile(envFile, "utf8")).toBe(
      "APP_URL=http://localhost\n# Set by the updater (System → update channel)\n" +
        `BUDGET_BUDGET_IMAGE=${REPO}:0.3.0\n`,
    );
  });

  it("remembers the channel after being replaced", async () => {
    docker.publish("sha256:beta", "v0.2.0-beta.1", `${REPO}:beta`);
    await new Updater(docker, options).setChannel("beta");
    const replacement = new Updater(docker, options);
    await replacement.restore();
    expect(replacement.status().channel).toBe("beta");
  });
});
