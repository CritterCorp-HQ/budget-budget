/** React side of the offline queue: entering, listing pending entries, running the sync. */
import { notifications } from "@mantine/notifications";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { type TransactionInput, useCreateTransaction } from "../routes/accounts/queries.ts";
import { meQuery } from "../session.ts";
import { getCurrentUser, getLastUser } from "./cache.ts";
import { isOnline, isTransientError } from "./network.ts";
import {
  enqueue,
  entriesOf,
  getQueue,
  loadQueue,
  type QueuedEntry,
  subscribeQueue,
} from "./queue.ts";
import { sendEntry } from "./send.ts";
import { startSync, triggerSync } from "./sync.ts";

const SYNC_INTERVAL_MS = 30_000;

/**
 * The signed-in user's id (from the session query). When the session is found to be over, the
 * last user is still returned: their queue stays on screen and is sent after signing in again.
 */
export function useUserId(): string | undefined {
  return useQuery(meQuery).data?.user.id ?? getLastUser() ?? undefined;
}

/** All queued entries (every user and budget) as they are right now. */
export const useQueue = () => useSyncExternalStore(subscribeQueue, getQueue);

/** The signed-in user's entries of one budget, optionally of one account, in entry order. */
export function usePendingEntries(workspaceId: string, accountId?: string): QueuedEntry[] {
  const userId = useUserId();
  const queue = useQueue();
  return useMemo(
    () =>
      userId
        ? entriesOf(queue, userId, workspaceId).filter(
            (e) => accountId === undefined || e.input.accountId === accountId,
          )
        : [],
    [queue, userId, workspaceId, accountId],
  );
}

/** Runs the sync while somebody is signed in (mounted once, in the app shell). */
export function useOfflineSync(userId: string | undefined) {
  const client = useQueryClient();
  useEffect(() => {
    void loadQueue();
    if (!userId) return;
    const runner = startSync({
      userId,
      send: sendEntry,
      onSynced: (entry) => {
        // The transaction now exists on the server: everything that shows it is out of date.
        void client.invalidateQueries({ queryKey: ["workspaces", entry.workspaceId] });
      },
      isOnline,
      intervalMs: SYNC_INTERVAL_MS,
    });
    return runner.stop;
  }, [userId, client]);
}

/**
 * Entering a new transaction, with or without a connection (ADR 0030). It gets its id here, so
 * whatever happens to the request, sending it again is harmless: online it is saved right away
 * (and, if the connection fails on the way, queued under the same id); offline it goes straight
 * into the queue. `onError` is called when it could be neither saved nor queued, or the server
 * refused it.
 */
export function useEnterTransaction(workspaceId: string) {
  const { t } = useTranslation();
  const create = useCreateTransaction(workspaceId);

  const queue = async (id: string, input: TransactionInput) => {
    const userId = getCurrentUser();
    if (!userId) throw new Error("not signed in");
    const { repeat: _repeat, id: _id, ...entered } = input;
    await enqueue({ id, userId, workspaceId, input: entered });
    notifications.show({ message: t("offline.queued") });
    void triggerSync();
  };

  const mutate = (input: TransactionInput, options: { onError: () => void }) => {
    const id = crypto.randomUUID();
    const queueOrFail = () =>
      queue(id, input).catch(() => {
        notifications.show({ color: "red", message: t("offline.queueFailed") });
        options.onError();
      });
    if (!isOnline()) {
      void queueOrFail();
      return;
    }
    create.mutate(
      { ...input, id },
      {
        onError: (error) => {
          if (isTransientError(error)) void queueOrFail();
          else options.onError();
        },
      },
    );
  };

  return { mutate, isPending: create.isPending };
}
