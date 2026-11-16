// Computes the next release for the release workflow from the git tags and writes
// tag=…, previous=… and prerelease=… to $GITHUB_OUTPUT (or stdout).
// Env: BUMP (patch | minor | major), BETA (true | false).
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { type Bump, nextRelease } from "../src/releases.ts";

const bump = process.env.BUMP as Bump;
if (!["patch", "minor", "major"].includes(bump)) {
  throw new Error(`BUMP must be patch, minor or major, got "${bump}"`);
}
const tags = execFileSync("git", ["tag", "--list", "v*"], { encoding: "utf8" })
  .split("\n")
  .filter(Boolean);
const next = nextRelease(tags, bump, process.env.BETA === "true");
const output = `tag=${next.tag}\nprevious=${next.previous ?? ""}\nprerelease=${next.prerelease}\n`;
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, output);
process.stdout.write(output);
