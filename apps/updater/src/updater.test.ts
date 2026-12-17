import { chmod, mkdir, mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ContainerInfo, DockerOps } from "./docker.ts";
import type { AppliedMigration, Migration } from "./migrations.ts";
import type { ReleaseInfo } from "./types.ts";
import {
  BusyError,
  ChannelUnavailableError,
  SignatureError,
  Updater,
  type UpdaterOptions,
} from "./updater.ts";
import type { ImageVerifier, VerifyResult } from "./verify.ts";

const BASE_MIGRATIONS: Migration[] = [{ tag: "0000_init", when: 100, hash: "h0" }];
const NEW_MIGRATION: Migration = { tag: "0001_next", when: 200, hash: "h1" };

const REPO = "ghcr.io/crittercorp-hq/budget-budget";
const REF = `${REPO}:edge`;

/** The digest reference the fake registry delivers an image under. */
const digestRef = (id: string) => `${REPO}@sha256:${id.replace("sha256:", "")}`;

/** Says yes unless told otherwise per digest reference, and remembers what it was asked. */
class FakeVerifier implements ImageVerifier {
  asked: string[] = [];
  results = new Map<string, VerifyResult>();
  fallback: VerifyResult = { ok: true };
  async verify(imageRef: string) {
    this.asked.push(imageRef);
    return this.results.get(imageRef) ?? this.fallback;
  }
}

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
  /** RepoDigests per image id; images not listed have one derived from their id. */
  digests = new Map<string, string[]>();
  /** Migrations per image id; images not listed have BASE_MIGRATIONS. */
  migrationsOf = new Map<string, Migration[]>();
  /** drizzle.__drizzle_migrations; recreate() applies the new image's migrations. */
  applied: AppliedMigration[] = BASE_MIGRATIONS.map((m) => ({ hash: m.hash, createdAt: m.when }));
  /** Whether migrations fail on start (the migrator's transaction leaves the database as is). */
  migrationsFail = false;
  #pendingHealth: string[] = [];
  calls: string[] = [];
  /** Everything that runs code from an image: release info, migration listing, containers. */
  executed: string[] = [];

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
    this.executed.push(`releaseInfo ${imageId}`);
    const info = this.infos.get(imageId);
    return info ? JSON.stringify(info) : null;
  }
  async migrations(imageId: string) {
    this.executed.push(`migrations ${imageId}`);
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
    const byDigest = ref.startsWith(`${REPO}@sha256:`) ? `sha256:${ref.split(":").pop()}` : ref;
    const id = this.local.get(ref) ?? byDigest;
    if (!this.images.has(id)) throw new Error(`No such image: ${ref}`);
    return {
      id,
      env: { APP_VERSION: this.images.get(id) ?? "?" },
      createdAt: "2026-11-13T00:00:00Z",
      // What the registry delivered the image under, unless a test says otherwise.
      repoDigests: this.digests.get(id) ?? [digestRef(id)],
    };
  }
  async dumpDatabase(_service: string, _user: string, _db: string, file: string) {
    this.calls.push("dump");
    await writeFile(file, "dump");
  }
  async recreate() {
    this.calls.push("recreate");
    this.executed.push("recreate");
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
    this.executed.push(`handoff ${imageId}`);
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
let verifier: FakeVerifier;
let options: UpdaterOptions;

beforeEach(async () => {
  docker = new FakeDocker();
  verifier = new FakeVerifier();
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
    verifier,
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
      `tag ${REF}`,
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
    expect(docker.calls).toEqual(["pull", "dump", `tag ${REF}`, "recreate"]);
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
    expect(docker.calls).toEqual([
      "pull",
      "dump",
      `tag ${REF}`,
      "recreate",
      `tag ${REF}`,
      "recreate",
    ]);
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
    repository: "crittercorp-hq/budget-budget",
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

describe("Updater signature verification", () => {
  const NEW = `sha256:${"b".repeat(64)}`;

  beforeEach(() => {
    docker.publish(NEW, "main@new");
  });

  it("installs an image whose signature verifies, checked by digest", async () => {
    const updater = new Updater(docker, options);
    await updater.startUpdate();

    expect(updater.status().lastUpdate).toMatchObject({ to: "main@new", ok: true });
    expect(updater.status().verification).toEqual({ enabled: true, rejected: null });
    // Only ever asked about the digest, never the tag.
    expect(verifier.asked.length).toBeGreaterThan(0);
    expect(new Set(verifier.asked)).toEqual(new Set([digestRef(NEW)]));
    expect(docker.app.imageId).toBe(NEW);
  });

  it("verifies before anything runs from the new image", async () => {
    const order: string[] = [];
    verifier.verify = async (ref) => {
      order.push(`verify ${ref}`, `executed so far: ${docker.executed.length}`);
      return { ok: true };
    };
    await new Updater(docker, options).check();
    expect(order).toEqual([`verify ${digestRef(NEW)}`, "executed so far: 0"]);
    // Release info and the migration listing ran afterwards, on the verified image.
    expect(docker.executed).toContain(`migrations ${NEW}`);
  });

  const refusals: [string, VerifyResult][] = [
    ["an unsigned image", { ok: false, reason: "no signatures found" }],
    [
      "an image signed by another identity",
      { ok: false, reason: "none of the expected identities matched" },
    ],
    ["a verification that fails to run", { ok: false, reason: "Could not run cosign: ENOENT" }],
  ];
  for (const [name, result] of refusals) {
    it(`refuses ${name} and runs nothing from it`, async () => {
      verifier.fallback = result;
      const updater = new Updater(docker, options);

      const checked = await updater.check();
      expect(checked.state).toBe("failed");
      expect(checked.available).toBeNull();
      expect(checked.lastError).toMatch(/Update refused: the signature .* could not be verified/);
      expect(checked.lastError).toContain(result.ok ? "" : result.reason);
      expect(checked.verification.rejected).toMatchObject({ digest: digestRef(NEW) });

      await updater.startUpdate();
      expect(updater.status().state).toBe("failed");
      expect(updater.status().lastUpdate).toBeNull();
      // No release info, no migration listing, no backup, no container, no hand-off.
      expect(docker.executed).toEqual([]);
      expect(docker.calls).not.toContain("dump");
      expect(docker.app.imageId).toBe("sha256:old");
    });
  }

  it("treats a verifier that throws as a refusal", async () => {
    verifier.verify = async () => {
      throw new Error("boom");
    };
    const status = await new Updater(docker, options).check();
    expect(status.state).toBe("failed");
    expect(status.lastError).toContain("boom");
    expect(docker.executed).toEqual([]);
  });

  it("puts the local tag back on the running image so compose can't start the refused one", async () => {
    verifier.fallback = { ok: false, reason: "no signatures found" };
    await new Updater(docker, options).check();
    expect(docker.local.get(REF)).toBe("sha256:old");
  });

  it("refuses an image the registry gave no digest for", async () => {
    docker.digests.set(NEW, []);
    const status = await new Updater(docker, options).check();
    expect(status.state).toBe("failed");
    expect(status.lastError).toMatch(/no digest/);
    expect(verifier.asked).toEqual([]);
    expect(docker.executed).toEqual([]);
  });

  it("ignores digests from another repository", async () => {
    docker.digests.set(NEW, [`ghcr.io/someone/else@sha256:${"b".repeat(64)}`]);
    const status = await new Updater(docker, options).check();
    expect(status.state).toBe("failed");
    expect(verifier.asked).toEqual([]);
  });

  it("refuses a verified digest that is not the pulled image", async () => {
    // The signed digest resolves to some other local image.
    const other = `sha256:${"c".repeat(64)}`;
    docker.digests.set(NEW, [digestRef(other)]);
    docker.images.set(other, "main@other");
    const status = await new Updater(docker, options).check();
    expect(status.state).toBe("failed");
    expect(status.lastError).toMatch(/not the image that was pulled/);
    expect(docker.executed).toEqual([]);
  });

  it("accepts the image if one of its digests verifies", async () => {
    const unsigned = `${REPO}@sha256:${"d".repeat(64)}`;
    docker.digests.set(NEW, [unsigned, digestRef(NEW)]);
    verifier.results.set(unsigned, { ok: false, reason: "no signatures found" });
    const status = await new Updater(docker, options).check();
    expect(status.state).toBe("idle");
    expect(status.available?.version).toBe("main@new");
  });

  it("clears the refusal once a verified image comes along", async () => {
    verifier.fallback = { ok: false, reason: "no signatures found" };
    const updater = new Updater(docker, options);
    await updater.check();
    expect(updater.status().verification.rejected).not.toBeNull();

    verifier.fallback = { ok: true };
    const status = await updater.check();
    expect(status.state).toBe("idle");
    expect(status.verification.rejected).toBeNull();
  });

  it("does not verify when the registry has nothing new", async () => {
    docker.remote.set(REF, "sha256:old");
    await new Updater(docker, options).check();
    expect(verifier.asked).toEqual([]);
  });

  it("verifies the channel's image too, before pinning it", async () => {
    const envFile = join(options.dataDir, "project.env");
    await writeFile(envFile, "APP_URL=http://localhost\n");
    docker.envFile = envFile;
    docker.infos.set("sha256:old", info("main@c2", "sha-c2", ["c2", "c1", "c0"]));
    docker.publish(NEW, "main@c3", REF, info("main@c3", "sha-c3", ["c3", "c2", "c1"]));
    verifier.fallback = { ok: false, reason: "no signatures found" };
    const updater = new Updater(docker, { ...options, envFile });

    await updater.startUpdate();
    expect(updater.status().state).toBe("failed");
    expect(await readFile(envFile, "utf8")).toBe("APP_URL=http://localhost\n");
    expect(docker.calls.some((call) => call.startsWith(`tag ${REPO}:sha-`))).toBe(false);
    expect(docker.executed).toEqual([]);
  });

  it("can be switched off, and says so", async () => {
    verifier.fallback = { ok: false, reason: "no signatures found" };
    const updater = new Updater(docker, { ...options, verifier: null });
    const status = await updater.check();
    expect(status.state).toBe("idle");
    expect(status.available?.version).toBe("main@new");
    expect(status.verification).toEqual({ enabled: false, rejected: null });
    expect(status.log.join("\n")).toContain("Signature verification is switched off");
    expect(verifier.asked).toEqual([]);
  });

  it("explains a refusal", () => {
    expect(new SignatureError("x").message).toMatch(/Nothing was run from it/);
  });
});

it("restricts existing backup permissions on startup", async () => {
  const dir = join(options.dataDir, "backups");
  const file = join(dir, "old.sql.gz");
  await mkdir(dir, { recursive: true });
  await writeFile(file, "dump");
  await chmod(file, 0o644);
  for (const path of [options.dataDir, dir]) await chmod(path, 0o755);
  await new Updater(docker, options).restore();
  for (const path of [options.dataDir, dir]) expect((await stat(path)).mode & 0o777).toBe(0o700);
  expect((await stat(file)).mode & 0o777).toBe(0o600);
});

it("warns and starts when backup permissions cannot be repaired", async ({ onTestFinished }) => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  onTestFinished(() => {
    warn.mockRestore();
  });
  await writeFile(join(options.dataDir, "backups"), "not a directory");
  await new Updater(docker, options).restore();
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("Could not secure backup permissions"));
});
