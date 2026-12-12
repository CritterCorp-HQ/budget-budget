/** What counts as "the server could not be reached", and the online state of the browser. */
import { useSyncExternalStore } from "react";

const TRANSIENT_STATUSES = new Set([502, 503, 504]);

/**
 * A request that failed because there was no connection (`fetch` rejects with a `TypeError`), or
 * because the server or its proxy was briefly unavailable (the updater restarts it): the entry is
 * fine, trying again later may work. Any other failure is an answer from the server.
 */
export function isTransientError(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" && TRANSIENT_STATUSES.has(status);
}

/** Like {@link isTransientError}, for a response that was received. */
export const isTransientStatus = (status: number) =>
  status >= 500 || status === 408 || status === 429;

export const isOnline = () => typeof navigator === "undefined" || navigator.onLine !== false;

function subscribe(onChange: () => void) {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

/** The browser's own idea of being online (`navigator.onLine`); it can be wrong, but not often. */
export function useOnline(): boolean {
  return useSyncExternalStore(subscribe, isOnline, () => true);
}
