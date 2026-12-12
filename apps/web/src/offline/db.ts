/**
 * A thin promise wrapper around IndexedDB: two object stores, `cache` (read cache of the data the
 * entry form needs) and `queue` (transactions entered offline, ADR 0030). Everything else in
 * `offline/` goes through these few functions, so it can be tested with `fake-indexeddb`.
 */

const DB_NAME = "budget-budget-offline";
const DB_VERSION = 1;

export type StoreName = "cache" | "queue";

let opened: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
  opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not available"));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore("cache", { keyPath: "key" });
      db.createObjectStore("queue", { keyPath: "id" });
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another tab upgrading the schema, or the browser closing the connection: reopen next time.
      db.onclose = () => {
        opened = undefined;
      };
      db.onversionchange = () => {
        db.close();
        opened = undefined;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
  });
  // A failed open (private mode, blocked storage) may succeed later; don't remember the failure.
  opened.catch(() => {
    opened = undefined;
  });
  return opened;
}

async function run<T>(
  store: StoreName,
  mode: IDBTransactionMode,
  work: (objectStore: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const request = work(tx.objectStore(store));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = () => reject(tx.error ?? request.error);
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

export const idbGet = <T>(store: StoreName, key: string) =>
  run<T | undefined>(store, "readonly", (s) => s.get(key));

export const idbGetAll = <T>(store: StoreName) => run<T[]>(store, "readonly", (s) => s.getAll());

export const idbPut = (store: StoreName, value: unknown) =>
  run(store, "readwrite", (s) => s.put(value));

export const idbDelete = (store: StoreName, key: string) =>
  run(store, "readwrite", (s) => s.delete(key));

/** Closes the connection and forgets it (tests, so each starts from a fresh database). */
export async function closeDb() {
  const db = await opened?.catch(() => undefined);
  db?.close();
  opened = undefined;
}
