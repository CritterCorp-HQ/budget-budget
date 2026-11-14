import { type SyncDeps, type SyncOptions, type SyncOutcome, syncConnection } from "./sync.ts";

/**
 * What routes need from the import machinery. Production uses the pg-boss scheduler
 * (`scheduler.ts`); tests and setups without a scheduler use {@link createInProcessImporter}.
 */
export interface Importer {
  /** Syncs now, in this request, and returns what happened (for "Sync now"). */
  syncNow(connectionId: string, options: SyncOptions): Promise<SyncOutcome>;
  /**
   * Asks for a sync in the background (e.g. after re-authorization). The in-process importer
   * runs it to completion before returning, so tests can assert on the result.
   */
  requestSync(connectionId: string, options: SyncOptions): Promise<void>;
  /** Re-reads the connection's schedule and status; call after creating or changing it. */
  reschedule(connectionId: string): Promise<void>;
}

export function createInProcessImporter(deps: SyncDeps): Importer {
  return {
    syncNow: (connectionId, options) => syncConnection(deps, connectionId, options),
    async requestSync(connectionId, options) {
      await syncConnection(deps, connectionId, options);
    },
    async reschedule() {},
  };
}
