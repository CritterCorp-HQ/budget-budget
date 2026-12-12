/**
 * Sending the queue (ADR 0030): on app start, when the browser comes back online and every so
 * often while it is online, strictly in the order the entries were made. There is no Background
 * Sync (Safari doesn't have it), so entries are only sent while the app is open.
 *
 * What a send can come to:
 * - `ok`: the server has the transaction (created now, or earlier: a replay is harmless because
 *   the entry's id is the transaction's id). The entry leaves the queue.
 * - `retry`: no connection or a server hiccup. Stop here, keep the order, try again later.
 * - `unauthorized`: the session ended. Stop, keep everything, ask the user to sign in.
 * - `rejected`: the server looked at the entry and said no (an account was deleted or closed
 *   meanwhile, …). The entry stays, marked failed, until the user fixes or discards it.
 */
import { useSyncExternalStore } from "react";
import {
  entriesOf,
  getQueue,
  loadQueue,
  markFailed,
  type QueuedEntry,
  type QueueError,
  removeEntry,
} from "./queue.ts";

export type SendResult =
  | { kind: "ok" }
  | { kind: "retry" }
  | { kind: "unauthorized" }
  | { kind: "rejected"; error: QueueError };

export type Send = (entry: QueuedEntry) => Promise<SendResult>;

export interface SyncStatus {
  running: boolean;
  /** The last attempt was answered with 401. */
  needsSignIn: boolean;
  /** Entries on their way right now: they can't be edited or discarded meanwhile. */
  inFlight: readonly string[];
}

let status: SyncStatus = { running: false, needsSignIn: false, inFlight: [] };
const listeners = new Set<() => void>();

function setStatus(patch: Partial<SyncStatus>) {
  status = { ...status, ...patch };
  for (const listener of listeners) listener();
}

export const getSyncStatus = () => status;
export function subscribeSyncStatus(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const useSyncStatus = () => useSyncExternalStore(subscribeSyncStatus, getSyncStatus);

/** Sends the user's pending entries one after the other; returns how many were taken over. */
export async function syncEntries(params: {
  userId: string;
  send: Send;
  /** After an entry was taken over by the server (refresh what shows it). */
  onSynced?: (entry: QueuedEntry) => void;
}): Promise<number> {
  await loadQueue();
  const pending = entriesOf(getQueue(), params.userId).filter((e) => e.status === "pending");
  let sent = 0;
  for (const entry of pending) {
    setStatus({ inFlight: [entry.id] });
    let result: SendResult;
    try {
      result = await params.send(entry);
    } catch {
      result = { kind: "retry" };
    }
    setStatus({ inFlight: [] });
    if (result.kind === "ok") {
      await removeEntry(entry.id);
      setStatus({ needsSignIn: false });
      sent += 1;
      params.onSynced?.(entry);
    } else if (result.kind === "rejected") {
      await markFailed(entry.id, result.error);
    } else if (result.kind === "unauthorized") {
      setStatus({ needsSignIn: true });
      break;
    } else {
      break;
    }
  }
  return sent;
}

export interface Runner {
  /** Sends now (or right after the running attempt, once). */
  trigger: () => Promise<void>;
  stop: () => void;
}

export interface RunnerDeps {
  userId: string;
  send: Send;
  onSynced?: (entry: QueuedEntry) => void;
  isOnline: () => boolean;
  /** How often to look for pending entries while online. */
  intervalMs: number;
}

/** Wires {@link syncEntries} to the triggers: now, `online`, tab visible again, and a timer. */
export function startSync(deps: RunnerDeps): Runner {
  let running: Promise<void> | undefined;
  let again = false;
  let stopped = false;

  const attempt = async () => {
    if (!deps.isOnline()) return;
    setStatus({ running: true });
    try {
      await syncEntries(deps);
    } finally {
      setStatus({ running: false });
    }
  };
  const trigger = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      do {
        again = false;
        await attempt();
      } while (again && !stopped);
    })().finally(() => {
      running = undefined;
    });
    return running;
  };

  const onOnline = () => void trigger();
  const onVisible = () => {
    if (document.visibilityState === "visible") void trigger();
  };
  window.addEventListener("online", onOnline);
  document.addEventListener("visibilitychange", onVisible);
  const timer = setInterval(() => {
    // Nothing to do (and no request to make) unless something is waiting.
    const waiting = entriesOf(getQueue(), deps.userId).some((e) => e.status === "pending");
    if (waiting) void trigger();
  }, deps.intervalMs);
  void trigger();

  const runner: Runner = {
    trigger,
    stop: () => {
      stopped = true;
      if (active === runner) active = undefined;
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(timer);
      setStatus({ running: false, needsSignIn: false, inFlight: [] });
    },
  };
  active = runner;
  return runner;
}

let active: Runner | undefined;

/** Sends the queue now if a runner is active (the app is open and somebody is signed in). */
export const triggerSync = () => active?.trigger() ?? Promise.resolve();
