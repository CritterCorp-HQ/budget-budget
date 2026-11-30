/** What the server needs from the updater: the shared token and the API types. */
export { deriveUpdaterToken } from "./token.ts";
export type {
  AvailableUpdate,
  Changes,
  Channel,
  CommitNote,
  ImageInfo,
  MigrationCheck,
  ReleaseNote,
  UpdateRecord,
  UpdaterState,
  UpdaterStatus,
  VerificationStatus,
} from "./types.ts";
export { CHANNELS } from "./types.ts";
