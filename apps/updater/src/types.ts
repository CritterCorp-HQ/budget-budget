import type { MigrationCheck } from "./migrations.ts";

export interface ImageInfo {
  imageId: string;
  /** APP_VERSION baked into the image, e.g. "main@abc1234" or "v1.2.0". */
  version: string;
  createdAt: string;
}

export const CHANNELS = ["stable", "beta", "dev"] as const;
/** stable = releases, beta = releases and pre-releases, dev = every commit on main. */
export type Channel = (typeof CHANNELS)[number];

export interface CommitNote {
  sha: string;
  /** Committer date, ISO 8601. */
  date: string;
  subject: string;
}

export interface ReleaseNote {
  /** Git tag, e.g. "v1.2.0" or "v1.3.0-beta.1". */
  tag: string;
  name: string;
  prerelease: boolean;
  publishedAt: string;
  /** The commit the tag points to. */
  commit: string;
  /** Release notes from GitHub, Markdown. */
  body: string;
}

/**
 * Written by CI (apps/updater/scripts/release-info.ts) into every image at
 * /app/release/release-info.json, so the updater knows a pulled image's history
 * and release notes without asking GitHub (the repository is private).
 */
export interface ReleaseInfo {
  /** GitHub repository, "owner/name", for links. */
  repository: string | null;
  version: string;
  commit: string;
  /** Image tag that pins exactly this build, e.g. "1.2.0" or "sha-abc1234". */
  imageTag: string;
  /** First-parent history of main up to `commit`, newest first. */
  history: CommitNote[];
  /** Published releases at build time (including this build's own release), newest first. */
  releases: ReleaseNote[];
}

/** What changed between the running version and an available one. */
export interface Changes {
  /** False if the running version can't be found in the new one's history (nothing to list). */
  known: boolean;
  repository: string | null;
  /** Releases after the running version, up to the new one, newest first. */
  releases: ReleaseNote[];
  /** Commits on main after the running version, up to the new one, newest first. */
  commits: CommitNote[];
}

export type { MigrationCheck };

export interface AvailableUpdate extends ImageInfo {
  changes: Changes;
  /** Whether the database can be migrated to this version; it is only installed if so. */
  migrations: MigrationCheck;
}

export type UpdaterState = "idle" | "checking" | "updating" | "failed";

export interface UpdateRecord {
  startedAt: string;
  finishedAt: string | null;
  from: string;
  to: string;
  backupFile: string | null;
  ok: boolean | null;
  error: string | null;
  /** The new version failed and the previous one was started again (database unchanged). */
  rolledBack?: boolean | undefined;
}

/** The signature check of pulled images (ADR 0025). */
export interface VerificationStatus {
  /** False when `UPDATER_VERIFY=false`: pulled images are used without checking a signature. */
  enabled: boolean;
  /**
   * Set while the channel's newest image is refused because its signature couldn't be verified.
   * It was neither run nor installed.
   */
  rejected: { digest: string; reason: string; at: string } | null;
}

export interface UpdaterStatus {
  state: UpdaterState;
  /** The update channel, or null when the updater follows the image tag in `.env` as it is. */
  channel: Channel | null;
  /**
   * Why the channel can't be changed: "env_readonly" when the project directory (and so `.env`)
   * is mounted read-only. Null if it can.
   */
  channelBlocker: "env_readonly" | null;
  /** The image the app container currently runs. */
  current: ImageInfo | null;
  /** A newer image that has been pulled and is ready to be rolled out. */
  available: AvailableUpdate | null;
  /**
   * The channel's newest image when it is older than what runs (after switching to a slower
   * channel). Nothing is offered until the channel catches up — migrations only go forward.
   */
  behind: ImageInfo | null;
  /** Signature verification of pulled images. */
  verification: VerificationStatus;
  lastCheckedAt: string | null;
  lastError: string | null;
  lastUpdate: UpdateRecord | null;
  /** Recent log lines, oldest first. */
  log: string[];
}
