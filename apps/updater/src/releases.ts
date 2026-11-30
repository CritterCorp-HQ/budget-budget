import type { Changes, Channel, CommitNote, ReleaseInfo, ReleaseNote } from "./types.ts";

/** Moving image tags per channel, pushed by CI (.github/workflows/ci.yml). */
export const CHANNEL_TAGS: Record<Channel, string> = {
  stable: "latest",
  beta: "beta",
  dev: "edge",
};

/** Channel of a moving tag (`…:edge` → dev); null for pinned or unknown tags. */
export function channelOfImageRef(ref: string): Channel | null {
  const tag = splitImageRef(ref).tag;
  const entry = Object.entries(CHANNEL_TAGS).find(([, t]) => t === tag);
  return entry ? (entry[0] as Channel) : null;
}

/** `ghcr.io/x/y:edge` → { repository: "ghcr.io/x/y", tag: "edge" } (a registry port is no tag). */
export function splitImageRef(ref: string): { repository: string; tag: string } {
  const withoutDigest = ref.split("@")[0] ?? ref;
  const colon = withoutDigest.lastIndexOf(":");
  if (colon > withoutDigest.lastIndexOf("/")) {
    return { repository: withoutDigest.slice(0, colon), tag: withoutDigest.slice(colon + 1) };
  }
  return { repository: withoutDigest, tag: "latest" };
}

export function parseReleaseInfo(json: string | null): ReleaseInfo | null {
  if (!json) return null;
  try {
    const info = JSON.parse(json) as Partial<ReleaseInfo>;
    if (typeof info.commit !== "string" || !info.commit || typeof info.imageTag !== "string") {
      return null;
    }
    return {
      repository: info.repository ?? null,
      version: info.version ?? "unknown",
      commit: info.commit,
      imageTag: info.imageTag,
      history: Array.isArray(info.history) ? info.history : [],
      releases: Array.isArray(info.releases) ? info.releases : [],
    };
  } catch {
    return null;
  }
}

/**
 * The commit a version was built from. Images before release info existed only carry their
 * version: `main@abc1234` names the commit, `v1.2.0` a release.
 */
export function commitOfVersion(version: string, known: ReleaseInfo | null): string | null {
  if (!known) return null;
  const sha = /@([0-9a-f]{7,40})$/.exec(version)?.[1];
  if (sha) return known.history.find((c) => c.sha.startsWith(sha))?.sha ?? null;
  return known.releases.find((r) => r.tag === version)?.commit ?? null;
}

export type Relation = "same" | "newer" | "older" | "unknown";

/** How `target` relates to the running build, by main's history (all builds come from main). */
export function relation(
  currentCommit: string | null,
  current: ReleaseInfo | null,
  target: ReleaseInfo | null,
): Relation {
  if (!currentCommit || !target) return "unknown";
  if (target.commit === currentCommit) return "same";
  if (target.history.some((c) => c.sha === currentCommit)) return "newer";
  if (current?.history.some((c) => c.sha === target.commit)) return "older";
  return "unknown";
}

const MAX_COMMITS = 300;

/** Releases and commits after the running build up to `target`, newest first. */
export function changesBetween(
  currentCommit: string | null,
  target: ReleaseInfo | null,
  channel: Channel | null,
): Changes {
  const repository = target?.repository ?? null;
  if (!target) return { known: false, repository, releases: [], commits: [] };
  const index = currentCommit ? target.history.findIndex((c) => c.sha === currentCommit) : -1;
  if (index < 0) {
    // Unknown starting point: at least show the new version's own release notes.
    const own = target.releases.filter((r) => r.commit === target.commit);
    return { known: false, repository, releases: own, commits: [] };
  }
  const commits = target.history.slice(0, index);
  const position = new Map(commits.map((c, i) => [c.sha, i]));
  const releases = target.releases
    .filter((r) => position.has(r.commit) && (channel !== "stable" || !r.prerelease))
    .sort((a, b) => (position.get(a.commit) ?? 0) - (position.get(b.commit) ?? 0));
  return { known: true, repository, releases, commits: commits.slice(0, MAX_COMMITS) };
}

/** Sets `KEY=value` in the contents of an env file, replacing an existing assignment. */
export function setEnvVar(content: string, key: string, value: string): string {
  const line = `${key}=${value}`;
  const pattern = new RegExp(`^\\s*(export\\s+)?${key}\\s*=.*$`, "m");
  if (pattern.test(content)) return content.replace(pattern, line);
  const separator = content === "" || content.endsWith("\n") ? "" : "\n";
  return `${content}${separator}# Set by the updater (System → update channel)\n${line}\n`;
}

// --- Release versions (used by the release workflow) -------------------------------------

export type Bump = "patch" | "minor" | "major";

interface Version {
  major: number;
  minor: number;
  patch: number;
  /** Beta number, null for a stable release. */
  beta: number | null;
}

const VERSION_TAG = /^v(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/;

export function parseVersionTag(tag: string): Version | null {
  const m = VERSION_TAG.exec(tag);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    beta: m[4] === undefined ? null : Number(m[4]),
  };
}

function compareVersions(a: Version, b: Version): number {
  return (
    a.major - b.major ||
    a.minor - b.minor ||
    a.patch - b.patch ||
    // A stable release comes after its betas.
    (a.beta ?? Number.POSITIVE_INFINITY) - (b.beta ?? Number.POSITIVE_INFINITY)
  );
}

function formatVersion(v: Version): string {
  return `v${v.major}.${v.minor}.${v.patch}${v.beta === null ? "" : `-beta.${v.beta}`}`;
}

/**
 * The next release tag. The bump is relative to the latest stable release; a beta gets the next
 * free beta number of that version. Release notes start at the previous release of the same
 * kind: a stable release lists everything since the last stable one, a beta everything since the
 * last release of any kind.
 */
export function nextRelease(
  tags: string[],
  bump: Bump,
  beta: boolean,
): { tag: string; previous: string | null; prerelease: boolean } {
  const versions = tags
    .map((tag) => ({ tag, version: parseVersionTag(tag) }))
    .filter((t): t is { tag: string; version: Version } => t.version !== null)
    .sort((a, b) => compareVersions(b.version, a.version));
  const lastStable = versions.find((t) => t.version.beta === null);

  const base = lastStable?.version ?? { major: 0, minor: 0, patch: 0, beta: null };
  const next: Version =
    bump === "major"
      ? { major: base.major + 1, minor: 0, patch: 0, beta: null }
      : bump === "minor"
        ? { major: base.major, minor: base.minor + 1, patch: 0, beta: null }
        : { major: base.major, minor: base.minor, patch: base.patch + 1, beta: null };
  if (beta) {
    const betas = versions
      .map((t) => t.version)
      .filter(
        (v) =>
          v.beta !== null &&
          v.major === next.major &&
          v.minor === next.minor &&
          v.patch === next.patch,
      );
    next.beta = Math.max(0, ...betas.map((v) => v.beta ?? 0)) + 1;
  }
  const tag = formatVersion(next);
  const previous = (beta ? versions[0] : lastStable)?.tag ?? null;
  return { tag, previous, prerelease: beta };
}

/** Builds the release info baked into an image (see ReleaseInfo). */
export function buildReleaseInfo(input: {
  repository: string | null;
  version: string;
  commit: string;
  /** Release tag of this build, if it is one. */
  releaseTag: string | null;
  history: CommitNote[];
  releases: ReleaseNote[];
}): ReleaseInfo {
  const imageTag = input.releaseTag
    ? input.releaseTag.replace(/^v/, "")
    : `sha-${input.commit.slice(0, 7)}`;
  const releases = [...input.releases].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  return {
    repository: input.repository,
    version: input.version,
    commit: input.commit,
    imageTag,
    history: input.history,
    releases,
  };
}
