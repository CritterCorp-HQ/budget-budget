import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { ContainerInfo, DockerOps } from "./docker.ts";
import { BusyError, Updater, type UpdaterOptions } from "./updater.ts";

const REF = "ghcr.io/frdnspnzr/budget-budget:edge";

/** A tiny in-memory Docker: images by id, one tag, an app and an updater container. */
class FakeDocker implements DockerOps {
  images = new Map([["sha256:old", "main@old"]]);
  tag = "sha256:old";
  /** What the registry would deliver on pull. */
  registry = "sha256:old";
  app = { imageId: "sha256:old", health: "healthy" as string | null };
  selfImageId = "sha256:old";
  /** Health states the app goes through after each recreate. */
  healthAfterRecreate = ["starting", "healthy"];
  #pendingHealth: string[] = [];
  calls: string[] = [];

  async pull() {
    this.calls.push("pull");
    this.tag = this.registry;
  }
  async container(): Promise<ContainerInfo> {
    const next = this.#pendingHealth.shift();
    if (next) this.app.health = next;
    return {
      id: "app",
      imageId: this.app.imageId,
      imageRef: REF,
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
    const id = ref === REF ? this.tag : ref;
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
    this.app = { imageId: this.tag, health: null };
    this.#pendingHealth = [...this.healthAfterRecreate];
  }
  async pruneImages() {
    this.calls.push("prune");
  }
  async handOffSelfUpdate(service: string, imageId: string) {
    this.calls.push(`handoff ${service} ${imageId}`);
  }

  publish(id: string, version: string) {
    this.images.set(id, version);
    this.registry = id;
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
    docker.healthAfterRecreate = ["unhealthy"];
    const updater = new Updater(docker, options);

    await updater.startUpdate();

    const status = updater.status();
    expect(status.state).toBe("failed");
    expect(status.lastUpdate).toMatchObject({ ok: false, to: "main@new" });
    expect(status.lastUpdate?.backupFile).toMatch(
      /^data\/backups\/budget-.*before-main_old\.sql\.gz$/,
    );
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

  it("skips pulling for locally built images", async () => {
    await new Updater(docker, { ...options, pull: false }).check();
    expect(docker.calls).toEqual([]);
  });
});
