// Writes the release info baked into the image (see ReleaseInfo in src/types.ts) to stdout.
// Run by CI before building the image, with the full git history checked out:
//   node apps/updater/scripts/release-info.ts > release-info.json
// Env: APP_VERSION, GITHUB_REPOSITORY, GH_TOKEN (to list releases), and for a release build
// RELEASE_TAG, RELEASE_PRERELEASE, RELEASE_NOTES (its draft isn't listed yet).
import { execFileSync } from "node:child_process";
import { buildReleaseInfo } from "../src/releases.ts";
import type { CommitNote, ReleaseNote } from "../src/types.ts";

const env = process.env;
const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();

const commit = git("rev-parse", "HEAD");
const history: CommitNote[] = git(
  "log",
  "--first-parent",
  "--max-count=2000",
  "--format=%H%x09%cI%x09%s",
  "HEAD",
)
  .split("\n")
  .filter(Boolean)
  .map((line) => {
    const [sha = "", date = "", ...subject] = line.split("\t");
    return { sha, date, subject: subject.join("\t") };
  });

const repository = env.GITHUB_REPOSITORY ?? null;
const releases: ReleaseNote[] = [];
if (repository) {
  try {
    const lines = execFileSync(
      "gh",
      ["api", "--paginate", `repos/${repository}/releases`, "--jq", ".[] | select(.draft | not)"],
      { encoding: "utf8" },
    );
    for (const line of lines.split("\n").filter(Boolean)) {
      const r = JSON.parse(line);
      let tagCommit: string;
      try {
        tagCommit = git("rev-list", "--max-count=1", r.tag_name);
      } catch {
        continue; // tag not fetched
      }
      releases.push({
        tag: r.tag_name,
        name: r.name || r.tag_name,
        prerelease: r.prerelease,
        publishedAt: r.published_at,
        commit: tagCommit,
        body: r.body ?? "",
      });
    }
  } catch (error) {
    console.error(`Could not list releases, building without release notes: ${error}`);
  }
}

const releaseTag = env.RELEASE_TAG || null;
if (releaseTag && !releases.some((r) => r.tag === releaseTag)) {
  releases.push({
    tag: releaseTag,
    name: releaseTag,
    prerelease: env.RELEASE_PRERELEASE === "true",
    publishedAt: new Date().toISOString(),
    commit,
    body: env.RELEASE_NOTES ?? "",
  });
}

const info = buildReleaseInfo({
  repository,
  version: env.APP_VERSION ?? "dev",
  commit,
  releaseTag,
  history,
  releases,
});
process.stdout.write(`${JSON.stringify(info)}\n`);
console.error(
  `release info: ${info.version} (${info.imageTag}), ${history.length} commits, ${releases.length} releases`,
);
