import { describe, expect, it } from "vitest";
import {
  buildReleaseInfo,
  changesBetween,
  channelOfImageRef,
  commitOfVersion,
  nextRelease,
  parseReleaseInfo,
  relation,
  setEnvVar,
  splitImageRef,
} from "./releases.ts";
import type { ReleaseInfo } from "./types.ts";

function info(history: string[], releases: [string, string, boolean?][] = []): ReleaseInfo {
  return buildReleaseInfo({
    repository: "o/r",
    version: "x",
    commit: history[0] ?? "",
    releaseTag: null,
    history: history.map((sha) => ({ sha, date: "2026-11-13T00:00:00Z", subject: sha })),
    releases: releases.map(([tag, commit, prerelease = false], i) => ({
      tag,
      name: tag,
      prerelease,
      commit,
      body: "",
      publishedAt: `2026-11-${String(10 + i).padStart(2, "0")}T00:00:00Z`,
    })),
  });
}

describe("image references", () => {
  it("splits repository and tag", () => {
    expect(splitImageRef("ghcr.io/a/b:edge")).toEqual({ repository: "ghcr.io/a/b", tag: "edge" });
    expect(splitImageRef("localhost:5000/b")).toEqual({
      repository: "localhost:5000/b",
      tag: "latest",
    });
    expect(splitImageRef("b:1.2.0@sha256:abc")).toEqual({ repository: "b", tag: "1.2.0" });
  });

  it("knows the channel of moving tags only", () => {
    expect(channelOfImageRef("ghcr.io/a/b:edge")).toBe("dev");
    expect(channelOfImageRef("ghcr.io/a/b:beta")).toBe("beta");
    expect(channelOfImageRef("ghcr.io/a/b")).toBe("stable");
    expect(channelOfImageRef("ghcr.io/a/b:sha-abc1234")).toBeNull();
    expect(channelOfImageRef("ghcr.io/a/b:1.2.0")).toBeNull();
  });
});

describe("release info", () => {
  it("pins releases by version and dev builds by commit", () => {
    const base = { repository: null, version: "v", history: [], releases: [] };
    expect(buildReleaseInfo({ ...base, commit: "abcdef123", releaseTag: "v1.2.0" }).imageTag).toBe(
      "1.2.0",
    );
    expect(buildReleaseInfo({ ...base, commit: "abcdef123", releaseTag: null }).imageTag).toBe(
      "sha-abcdef1",
    );
  });

  it("ignores missing or broken files", () => {
    expect(parseReleaseInfo(null)).toBeNull();
    expect(parseReleaseInfo("{}")).toBeNull();
    expect(parseReleaseInfo("not json")).toBeNull();
    expect(parseReleaseInfo(JSON.stringify(info(["a"])))?.commit).toBe("a");
  });

  it("finds the commit of images without release info by their version", () => {
    const known = info(["c3abcdef", "c2abcdef"], [["v1.0.0", "c2abcdef"]]);
    expect(commitOfVersion("main@c2abcde", known)).toBe("c2abcdef");
    expect(commitOfVersion("v1.0.0", known)).toBe("c2abcdef");
    expect(commitOfVersion("main@fffffff", known)).toBeNull();
    expect(commitOfVersion("main@c2abcde", null)).toBeNull();
  });
});

describe("relation", () => {
  const old = info(["c1", "c0"]);
  const current = info(["c2", "c1", "c0"]);
  const next = info(["c3", "c2", "c1", "c0"]);

  it("orders builds along main's history", () => {
    expect(relation("c2", current, next)).toBe("newer");
    expect(relation("c2", current, old)).toBe("older");
    expect(relation("c2", current, current)).toBe("same");
    expect(relation(null, current, next)).toBe("unknown");
    expect(relation("zz", null, old)).toBe("unknown");
  });
});

describe("changesBetween", () => {
  const target = info(
    ["c5", "c4", "c3", "c2", "c1"],
    [
      ["v0.1.0", "c1"],
      ["v0.2.0-beta.1", "c3", true],
      ["v0.2.0", "c5"],
    ],
  );

  it("lists releases and commits after the running build, newest first", () => {
    const changes = changesBetween("c2", target, "beta");
    expect(changes.known).toBe(true);
    expect(changes.releases.map((r) => r.tag)).toEqual(["v0.2.0", "v0.2.0-beta.1"]);
    expect(changes.commits.map((c) => c.sha)).toEqual(["c5", "c4", "c3"]);
  });

  it("skips pre-releases on the stable channel", () => {
    expect(changesBetween("c1", target, "stable").releases.map((r) => r.tag)).toEqual(["v0.2.0"]);
  });

  it("shows only the new release's notes when the starting point is unknown", () => {
    const changes = changesBetween("elsewhere", target, "stable");
    expect(changes.known).toBe(false);
    expect(changes.releases.map((r) => r.tag)).toEqual(["v0.2.0"]);
    expect(changes.commits).toEqual([]);
  });
});

describe("setEnvVar", () => {
  it("replaces an existing assignment", () => {
    expect(setEnvVar("A=1\nIMG=old\nB=2\n", "IMG", "new")).toBe("A=1\nIMG=new\nB=2\n");
  });

  it("leaves comments alone and appends", () => {
    expect(setEnvVar("# IMG=commented\nA=1", "IMG", "new")).toBe(
      "# IMG=commented\nA=1\n# Set by the updater (System → update channel)\nIMG=new\n",
    );
  });
});

describe("nextRelease", () => {
  it("starts at 0.1.0", () => {
    expect(nextRelease([], "minor", false)).toEqual({
      tag: "v0.1.0",
      previous: null,
      prerelease: false,
    });
  });

  it("bumps from the latest stable release", () => {
    const tags = ["v0.1.0", "v0.1.1", "v0.2.0-beta.1", "something-else"];
    expect(nextRelease(tags, "patch", false).tag).toBe("v0.1.2");
    expect(nextRelease(tags, "minor", false)).toEqual({
      tag: "v0.2.0",
      previous: "v0.1.1",
      prerelease: false,
    });
    expect(nextRelease(tags, "major", false).tag).toBe("v1.0.0");
  });

  it("counts betas up and starts their notes at the last release of any kind", () => {
    const tags = ["v0.1.0", "v0.2.0-beta.1"];
    expect(nextRelease(tags, "minor", true)).toEqual({
      tag: "v0.2.0-beta.2",
      previous: "v0.2.0-beta.1",
      prerelease: true,
    });
    expect(nextRelease(["v0.1.0"], "minor", true).tag).toBe("v0.2.0-beta.1");
  });
});
