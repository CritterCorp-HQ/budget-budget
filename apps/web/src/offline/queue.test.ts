import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";
import { closeDb } from "./db.ts";
import {
  clearUserQueue,
  editEntry,
  enqueue,
  entriesOf,
  getQueue,
  loadQueue,
  markFailed,
  type QueuedInput,
  removeEntry,
  subscribeQueue,
} from "./queue.ts";

const input = (patch: Partial<QueuedInput> = {}): QueuedInput => ({
  accountId: "acc-1",
  date: "2026-12-12",
  amount: -450,
  payeeName: "Bäcker",
  transferAccountId: null,
  categoryId: null,
  memo: "",
  ...patch,
});

beforeEach(async () => {
  await closeDb();
  globalThis.indexedDB = new IDBFactory();
  await loadQueue();
});

describe("offline queue", () => {
  it("keeps entries in the order they were made, per user and budget", async () => {
    await enqueue({ id: "a", userId: "u1", workspaceId: "b1", input: input({ memo: "first" }) });
    await enqueue({ id: "b", userId: "u2", workspaceId: "b1", input: input() });
    await enqueue({ id: "c", userId: "u1", workspaceId: "b2", input: input() });
    await enqueue({ id: "d", userId: "u1", workspaceId: "b1", input: input({ memo: "last" }) });

    expect(entriesOf(getQueue(), "u1").map((e) => e.id)).toEqual(["a", "c", "d"]);
    expect(entriesOf(getQueue(), "u1", "b1").map((e) => e.id)).toEqual(["a", "d"]);
    expect(entriesOf(getQueue(), "u2").map((e) => e.id)).toEqual(["b"]);
  });

  it("survives a reload: it is read back from IndexedDB", async () => {
    await enqueue({ id: "a", userId: "u1", workspaceId: "b1", input: input({ memo: "kept" }) });
    await markFailed("a", { code: "account_closed", status: 409 });

    await loadQueue();
    const [entry] = getQueue();
    expect(entry).toMatchObject({
      id: "a",
      userId: "u1",
      workspaceId: "b1",
      status: "failed",
      error: { code: "account_closed", status: 409 },
      input: { memo: "kept", amount: -450 },
    });
  });

  it("makes an edited entry pending again and clears its error", async () => {
    await enqueue({ id: "a", userId: "u1", workspaceId: "b1", input: input() });
    await markFailed("a", { code: "invalid_reference", field: "categoryId", status: 400 });
    await editEntry("a", input({ categoryId: "cat-2" }));

    await loadQueue();
    const [entry] = getQueue();
    expect(entry?.status).toBe("pending");
    expect(entry?.error).toBeUndefined();
    expect(entry?.input.categoryId).toBe("cat-2");
  });

  it("removes single entries and everything of one user", async () => {
    await enqueue({ id: "a", userId: "u1", workspaceId: "b1", input: input() });
    await enqueue({ id: "b", userId: "u1", workspaceId: "b1", input: input() });
    await enqueue({ id: "c", userId: "u2", workspaceId: "b1", input: input() });

    await removeEntry("a");
    expect(getQueue().map((e) => e.id)).toEqual(["b", "c"]);

    await clearUserQueue("u1");
    expect(getQueue().map((e) => e.id)).toEqual(["c"]);
    await loadQueue();
    expect(getQueue().map((e) => e.id)).toEqual(["c"]);
  });

  it("tells subscribers about every change", async () => {
    let calls = 0;
    const unsubscribe = subscribeQueue(() => {
      calls += 1;
    });
    await enqueue({ id: "a", userId: "u1", workspaceId: "b1", input: input() });
    await markFailed("a", { code: "x", status: 400 });
    await removeEntry("a");
    unsubscribe();
    await enqueue({ id: "b", userId: "u1", workspaceId: "b1", input: input() });
    expect(calls).toBe(3);
  });

  it("stores split lines and tags as entered", async () => {
    await enqueue({
      id: "a",
      userId: "u1",
      workspaceId: "b1",
      input: input({
        splits: [
          { amount: -300, categoryId: "c1", memo: "" },
          { amount: -150, categoryId: null, memo: "Rest" },
        ],
        tagIds: ["t1"],
      }),
    });
    await loadQueue();
    expect(getQueue()[0]?.input).toMatchObject({
      splits: [{ amount: -300 }, { amount: -150, memo: "Rest" }],
      tagIds: ["t1"],
    });
  });
});
