import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Guards for the supply-chain rules of ADR 0025: everything a build pulls in is pinned by
// content (Dependabot moves the pins), and only the jobs that publish may write packages or
// request an OIDC token for signing.

const root = fileURLToPath(new URL("../../../", import.meta.url));
const read = (path: string) => readFileSync(join(root, path), "utf8");

const workflowDir = ".github/workflows";
const workflows = readdirSync(join(root, workflowDir))
  .filter((file) => file.endsWith(".yml"))
  .map((file) => ({ file, text: read(join(workflowDir, file)) }));

describe("GitHub Actions", () => {
  it("finds the workflows", () => {
    expect(workflows.map((w) => w.file)).toEqual(expect.arrayContaining(["ci.yml", "release.yml"]));
  });

  it("pins every action by full commit SHA with its version as a comment", () => {
    for (const { file, text } of workflows) {
      const uses = [...text.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/gm)];
      expect(uses.length, file).toBeGreaterThan(0);
      for (const [, action = "", rest = ""] of uses) {
        if (action.startsWith("./")) continue; // a workflow of this repository
        expect(action, `${file}: ${action}`).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
        expect(rest.trim(), `${file}: ${action}`).toMatch(/^# v\d+\.\d+\.\d+\S*$/);
      }
    }
  });

  it("starts from read-only permissions at the top of every workflow", () => {
    for (const { file, text } of workflows) {
      expect(text, file).toMatch(/^permissions:\n {2}contents: read\n/m);
    }
  });

  it("grants write and signing permissions only to the jobs that publish", () => {
    for (const { file, text } of workflows) {
      // Everything after the top-level `jobs:` key, split into jobs.
      const jobs = text.split(/^jobs:\n/m)[1]?.split(/^ {2}(?=[\w-]+:\n)/m) ?? [];
      for (const job of jobs) {
        const name = /^([\w-]+):/.exec(job)?.[1] ?? "?";
        if (/id-token:\s*write/.test(job)) {
          expect(job, `${file}: ${name} requests an OIDC token`).toMatch(/packages:\s*write/);
        }
        if (/packages:\s*write/.test(job)) {
          // Only the image build/push job (ci.yml) and the release job that calls it.
          expect(["image", "build"], `${file}: ${name}`).toContain(name);
        }
      }
    }
  });

  it("never checks out with credentials that a later step could misuse", () => {
    for (const { file, text } of workflows) {
      const checkouts = text.split("actions/checkout@").slice(1);
      for (const checkout of checkouts) {
        expect(checkout.split(/\n\s*- /)[0] ?? "", file).toContain("persist-credentials: false");
      }
    }
  });
});

describe("Dockerfile", () => {
  const dockerfile = read("Dockerfile");

  it("pins every image it builds from or copies from by digest", () => {
    const stages = new Set<string>();
    for (const [, image = "", stage] of dockerfile.matchAll(/^FROM\s+(\S+)(?:\s+AS\s+(\S+))?/gim)) {
      if (!stages.has(image)) {
        expect(image, "FROM").toMatch(/^[\w./-]+:[\w.-]+@sha256:[0-9a-f]{64}$/);
      }
      if (stage) stages.add(stage);
    }
    for (const [, source = ""] of dockerfile.matchAll(/^COPY\s+--from=(\S+)/gim)) {
      // A named stage of this Dockerfile, not an external image.
      expect(stages.has(source), `COPY --from=${source}`).toBe(true);
    }
  });

  it("ships cosign for the updater", () => {
    expect(dockerfile).toMatch(/^FROM ghcr\.io\/sigstore\/cosign\/cosign:v\d+\.\d+\.\d+@sha256:/m);
    expect(dockerfile).toMatch(/COPY --from=cosign \/ko-app\/cosign \/usr\/local\/bin\/cosign/);
  });
});

describe("Dependabot", () => {
  const dependabot = read(".github/dependabot.yml");

  it("keeps Actions, Docker base images and npm packages current", () => {
    for (const ecosystem of ["github-actions", "docker", "npm"]) {
      expect(dependabot).toContain(`package-ecosystem: ${ecosystem}`);
    }
  });
});
