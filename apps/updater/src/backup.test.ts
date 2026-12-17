import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { DockerCli } from "./docker.ts";

it("creates private dumps without transient authentication data", async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), "backup-"));
  onTestFinished(() => rm(dir, { recursive: true }));
  const file = join(dir, "new.sql.gz");
  let dump: string[] = [];
  const docker = new DockerCli(async (_, args, options) => {
    if (options?.stdout) {
      dump = args;
      options.stdout.end("dump");
    }
    const labels = {
      "com.docker.compose.project": "budget",
      "com.docker.compose.project.working_dir": "/project",
      "com.docker.compose.project.config_files": "/project/compose.yaml",
    };
    return { code: 0, stderr: "", stdout: JSON.stringify([{ Config: { Labels: labels } }]) };
  });
  await docker.dumpDatabase("db", "budget", "budget", file);
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  expect(dump.slice(dump.indexOf("pg_dump"))).toEqual([
    "pg_dump",
    "--username",
    "budget",
    "--dbname",
    "budget",
    "--exclude-table-data=public.sessions",
    "--exclude-table-data=public.verifications",
    "--exclude-table-data=public.known_devices",
  ]);
});
