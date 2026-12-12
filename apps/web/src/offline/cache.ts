/**
 * The read cache (ADR 0030): the data the new-transaction form needs (accounts, categories,
 * payees, tags) and the session (`me`, `setup`) is copied to IndexedDB whenever it was loaded, and
 * served from there when the network is gone, so the app can start and the form can be used
 * offline. Everything is best effort: when IndexedDB is unavailable the app simply behaves as it
 * did before.
 *
 * Records belong to a user; signing out deletes theirs.
 */
import { idbDelete, idbGet, idbGetAll, idbPut } from "./db.ts";
import { isTransientError } from "./network.ts";

interface CacheRecord {
  key: string;
  userId: string | null;
  data: unknown;
  updatedAt: number;
}

let currentUser: string | null = null;
let lastUser: string | null = null;

/**
 * The signed-in user the cache is read and written for (set when `me` has loaded). `null` when
 * the session turned out to be over; the user is still remembered as {@link getLastUser}, whose
 * queue keeps being sent (and asks for a new sign-in) until `forgetUser` (sign-out).
 */
export const setCurrentUser = (userId: string | null) => {
  currentUser = userId;
  if (userId) lastUser = userId;
};
export const getCurrentUser = () => currentUser;
export const getLastUser = () => lastUser;
export const forgetUser = () => {
  currentUser = null;
  lastUser = null;
};

export async function writeCache(key: string, userId: string | null, data: unknown) {
  try {
    await idbPut("cache", { key, userId, data, updatedAt: Date.now() } satisfies CacheRecord);
  } catch {
    // Best effort.
  }
}

export async function readCache<T>(key: string): Promise<T | undefined> {
  try {
    return (await idbGet<CacheRecord>("cache", key))?.data as T | undefined;
  } catch {
    return undefined;
  }
}

const recordKey = (userId: string, queryKey: readonly unknown[]) =>
  `${userId}:${JSON.stringify(queryKey)}`;

/**
 * Runs `fetcher` (a query function) and keeps its result for offline use. If the server can't be
 * reached, the last result is returned instead; any other error is passed on. Without a signed-in
 * user it just runs the fetcher.
 */
export async function persisted<T>(
  queryKey: readonly unknown[],
  fetcher: () => Promise<T>,
): Promise<T> {
  const userId = currentUser;
  if (!userId) return fetcher();
  const key = recordKey(userId, queryKey);
  try {
    const data = await fetcher();
    void writeCache(key, userId, data);
    return data;
  } catch (error) {
    if (isTransientError(error)) {
      const kept = await readCache<T>(key);
      if (kept !== undefined) return kept;
    }
    throw error;
  }
}

/**
 * Like {@link persisted}, for data that exists before anybody is known to be signed in (`setup`,
 * `me`): `userOf` says whose it is (`null`: nobody's) and `null` results are not kept.
 */
export async function keepOffline<T>(
  key: string,
  fetcher: () => Promise<T>,
  userOf: (data: NonNullable<T>) => string | null = () => null,
): Promise<T> {
  try {
    const data = await fetcher();
    if (data != null) void writeCache(key, userOf(data), data);
    return data;
  } catch (error) {
    if (isTransientError(error)) {
      const kept = await readCache<T>(key);
      if (kept !== undefined) return kept;
    }
    throw error;
  }
}

/** Deletes everything cached for `userId` (sign-out). */
export async function clearUserCache(userId: string) {
  try {
    const records = await idbGetAll<CacheRecord>("cache");
    await Promise.all(
      records.filter((r) => r.userId === userId).map((r) => idbDelete("cache", r.key)),
    );
  } catch {
    // Best effort.
  }
}
