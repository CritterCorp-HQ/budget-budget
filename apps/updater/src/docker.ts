import { createWriteStream } from "node:fs";
import { hostname } from "node:os";
import { join, relative } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import type { Exec } from "./exec.ts";

export interface ContainerInfo {
  id: string;
  imageId: string;
  /** Image reference the container was created from, e.g. ghcr.io/…:edge */
  imageRef: string;
  env: Record<string, string>;
  health: string | null;
  labels: Record<string, string>;
}

export interface ImageDetails {
  id: string;
  env: Record<string, string>;
  createdAt: string;
  /**
   * `repository@sha256:…` references the registry delivered this image under (the digest of the
   * manifest or image index that was pulled); empty for images that were built locally.
   */
  repoDigests: string[];
}

/** Everything the updater does with Docker. Faked in tests. */
export interface DockerOps {
  /** Pulls the image of a Compose service as configured. */
  pull(service: string): Promise<void>;
  /** Pulls any image reference, e.g. a channel's moving tag. */
  pullImage(ref: string): Promise<void>;
  tag(source: string, target: string): Promise<void>;
  /** Removes a tag; the image itself goes once nothing else uses it. */
  removeTag(ref: string): Promise<void>;
  /** Contents of the image's release info file, null if it has none (older images). */
  releaseInfo(imageId: string): Promise<string | null>;
  /** The image's database migrations: JSON `Migration[]` (see migrations.ts). */
  migrations(imageId: string): Promise<string>;
  /**
   * Rows of drizzle.__drizzle_migrations as psql `hash|created_at` lines; "" if the table
   * doesn't exist yet.
   */
  appliedMigrations(service: string, user: string, database: string): Promise<string>;
  container(service: string): Promise<ContainerInfo | null>;
  self(): Promise<ContainerInfo>;
  /** Inspects an image by tag, digest reference or id. Never runs anything from it. */
  image(ref: string): Promise<ImageDetails>;
  dumpDatabase(service: string, user: string, database: string, file: string): Promise<void>;
  recreate(service: string): Promise<void>;
  pruneImages(): Promise<void>;
  /** Recreates the updater container itself from a helper container running `imageId`. */
  handOffSelfUpdate(service: string, imageId: string): Promise<void>;
}

/** Where the Dockerfile puts the release info written by CI. */
const RELEASE_INFO_PATH = "/app/release/release-info.json";

/**
 * Lists an image's migrations with the hashes Drizzle computes (sha256 of the SQL file). Runs
 * inside the image, so it works for every version, including ones built before this check.
 */
const LIST_MIGRATIONS = `
const fs = require("node:fs"), crypto = require("node:crypto");
const dir = "/app/apps/server/drizzle";
const journal = JSON.parse(fs.readFileSync(dir + "/meta/_journal.json", "utf8"));
process.stdout.write(JSON.stringify(journal.entries.map((e) => ({
  tag: e.tag,
  when: e.when,
  hash: crypto.createHash("sha256").update(fs.readFileSync(dir + "/" + e.tag + ".sql").toString()).digest("hex"),
}))));`;

interface ComposeProject {
  name: string;
  /** Project directory on the host. */
  workingDir: string;
  /** Compose files on the host. */
  configFiles: string[];
}

/**
 * Talks to the Docker daemon through the CLI and `docker compose`, using the
 * Compose labels of the updater's own container to find its project. The
 * project directory is mounted read-only at `projectMount`.
 */
export class DockerCli implements DockerOps {
  readonly #exec: Exec;
  readonly #projectMount: string;
  #project: ComposeProject | undefined;

  constructor(exec: Exec, { projectMount = "/project" } = {}) {
    this.#exec = exec;
    this.#projectMount = projectMount;
  }

  async pull(service: string) {
    await this.#compose(["pull", "--quiet", service]);
  }

  async pullImage(ref: string) {
    await this.#docker(["pull", "--quiet", ref]);
  }

  async tag(source: string, target: string) {
    await this.#docker(["tag", source, target]);
  }

  async removeTag(ref: string) {
    // --force untags even while a container (the updater itself) still uses the image.
    await this.#docker(["image", "rm", "--force", ref]);
  }

  async releaseInfo(imageId: string) {
    const result = await this.#exec("docker", [
      "run",
      "--rm",
      "--network",
      "none",
      "--entrypoint",
      "cat",
      imageId,
      RELEASE_INFO_PATH,
    ]);
    return result.code === 0 ? result.stdout : null;
  }

  migrations(imageId: string) {
    return this.#docker([
      "run",
      "--rm",
      "--network",
      "none",
      "--entrypoint",
      "node",
      imageId,
      "--input-type=commonjs",
      "--eval",
      LIST_MIGRATIONS,
    ]);
  }

  async appliedMigrations(service: string, user: string, database: string) {
    const args = [...(await this.#composeBase()), "exec", "-T", service];
    const result = await this.#exec("docker", [
      ...args,
      "psql",
      "--username",
      user,
      "--dbname",
      database,
      "--no-align",
      "--tuples-only",
      "--field-separator=|",
      "--command",
      "select hash, created_at from drizzle.__drizzle_migrations order by created_at",
    ]);
    if (result.code === 0) return result.stdout;
    if (/does not exist/.test(result.stderr)) return "";
    throw new Error(`Reading the applied migrations failed: ${result.stderr.trim()}`);
  }

  async container(service: string) {
    const id = (await this.#compose(["ps", "--all", "--quiet", service])).trim();
    return id ? this.#inspectContainer(id) : null;
  }

  self() {
    return this.#inspectContainer(hostname());
  }

  async image(ref: string): Promise<ImageDetails> {
    const [image] = JSON.parse(await this.#docker(["image", "inspect", ref]));
    return {
      id: image.Id,
      env: parseEnv(image.Config?.Env),
      createdAt: image.Created,
      repoDigests: image.RepoDigests ?? [],
    };
  }

  async dumpDatabase(service: string, user: string, database: string, file: string) {
    const gzip = createGzip();
    const written = pipeline(gzip, createWriteStream(file, { flags: "wx", mode: 0o600 }));
    const args = [...(await this.#composeBase()), "exec", "-T", service];
    const result = await this.#exec(
      "docker",
      [
        ...args,
        "pg_dump",
        "--username",
        user,
        "--dbname",
        database,
        "--exclude-table-data=public.sessions",
        "--exclude-table-data=public.verifications",
        "--exclude-table-data=public.known_devices",
      ],
      { stdout: gzip },
    );
    if (!gzip.writableEnded) gzip.end();
    await written;
    if (result.code !== 0) {
      throw new Error(`pg_dump failed (${result.code}): ${result.stderr.trim()}`);
    }
  }

  async recreate(service: string) {
    await this.#compose(["up", "--detach", "--no-deps", service]);
  }

  async pruneImages() {
    await this.#docker(["image", "prune", "--force"]);
  }

  async handOffSelfUpdate(service: string, imageId: string) {
    const project = await this.#composeProject();
    const name = `${project.name}-updater-handoff`;
    await this.#exec("docker", ["rm", "--force", name]);
    await this.#docker([
      "run",
      "--detach",
      "--rm",
      "--name",
      name,
      "--user",
      "root",
      "--volume",
      "/var/run/docker.sock:/var/run/docker.sock",
      "--volume",
      `${project.workingDir}:${project.workingDir}:ro`,
      "--entrypoint",
      "docker",
      imageId,
      "compose",
      "--project-name",
      project.name,
      "--project-directory",
      project.workingDir,
      ...project.configFiles.flatMap((file) => ["--file", file]),
      "up",
      "--detach",
      "--no-deps",
      service,
    ]);
  }

  async #inspectContainer(id: string): Promise<ContainerInfo> {
    const [container] = JSON.parse(await this.#docker(["container", "inspect", id]));
    return {
      id: container.Id,
      imageId: container.Image,
      imageRef: container.Config.Image,
      env: parseEnv(container.Config.Env),
      health: container.State?.Health?.Status ?? null,
      labels: container.Config.Labels ?? {},
    };
  }

  async #composeProject(): Promise<ComposeProject> {
    if (!this.#project) {
      const { labels } = await this.self();
      const name = labels["com.docker.compose.project"];
      const workingDir = labels["com.docker.compose.project.working_dir"];
      const configFiles = labels["com.docker.compose.project.config_files"];
      if (!name || !workingDir || !configFiles) {
        throw new Error("The updater must run as a service of the Budget Budget Compose project");
      }
      this.#project = { name, workingDir, configFiles: configFiles.split(",") };
    }
    return this.#project;
  }

  /** Compose arguments for commands run from inside this container. */
  async #composeBase(): Promise<string[]> {
    const project = await this.#composeProject();
    return [
      "compose",
      "--project-name",
      project.name,
      "--project-directory",
      this.#projectMount,
      ...project.configFiles.flatMap((file) => [
        "--file",
        join(this.#projectMount, relative(project.workingDir, file)),
      ]),
    ];
  }

  async #compose(args: string[]): Promise<string> {
    return this.#docker([...(await this.#composeBase()), ...args]);
  }

  async #docker(args: string[]): Promise<string> {
    const result = await this.#exec("docker", args);
    if (result.code !== 0) {
      throw new Error(`docker ${args.slice(0, 2).join(" ")} failed: ${result.stderr.trim()}`);
    }
    return result.stdout;
  }
}

function parseEnv(env: string[] | null | undefined): Record<string, string> {
  return Object.fromEntries(
    (env ?? []).map((entry) => {
      const index = entry.indexOf("=");
      return [entry.slice(0, index), entry.slice(index + 1)];
    }),
  );
}
