export interface ImageInfo {
  imageId: string;
  /** APP_VERSION baked into the image, e.g. "main@abc1234" or "v1.2.0". */
  version: string;
  createdAt: string;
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
}

export interface UpdaterStatus {
  state: UpdaterState;
  /** The image the app container currently runs. */
  current: ImageInfo | null;
  /** A newer image that has been pulled and is ready to be rolled out. */
  available: ImageInfo | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  lastUpdate: UpdateRecord | null;
  /** Recent log lines, oldest first. */
  log: string[];
}
