import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDb } from "./db.ts";
import { enqueue, getQueue, loadQueue, type QueuedEntry, type QueuedInput } from "./queue.ts";
import { getSyncStatus, type Send, type SendResult, startSync, syncEntries } from "./sync.ts";

const input = (memo: string): QueuedInput => ({
  accountId: "acc-1",
  date: "2026-12-12",
  amount: -100,
  payeeName: null,
  transferAccountId: null,
  categoryId: null,
  memo,
});

const add = (id: string, userId = "u1") =>
  enqueue({ id, userId, workspaceId: "b1", input: input(id) });

/** A server that answers with what `answers` says per entry id (default: ok) and records the order. */
function server(answers: Record<string, SendResult> = {}) {
  const sent: string[] = [];
  const send: Send = async (entry: QueuedEntry) => {
    sent.push(entry.id);
    return answers[entry.id] ?? { kind: "ok" };
  };
  return { send, sent };
}

beforeEach(async () => {
  await closeDb();
  globalThis.indexedDB = new IDBFactory();
  await loadQueue();
});

describe("syncEntries", () => {
  it("sends in entry order and removes what the server took over", async () => {
    await add("a");
    await add("b");
    await add("c");
    const { send, sent } = server();
    const synced: string[] = [];

    const count = await syncEntries({ userId: "u1", send, onSynced: (e) => synced.push(e.id) });

    expect(count).toBe(3);
    expect(sent).toEqual(["a", "b", "c"]);
    expect(synced).toEqual(["a", "b", "c"]);
    expect(getQueue()).toEqual([]);
    await loadQueue();
    expect(getQueue()).toEqual([]);
  });

  it("only sends the entries of the signed-in user", async () => {
    await add("mine");
    await add("theirs", "u2");
    const { send, sent } = server();
    await syncEntries({ userId: "u1", send });
    expect(sent).toEqual(["mine"]);
    expect(getQueue().map((e) => e.id)).toEqual(["theirs"]);
  });

  it("stops at a connection problem and keeps order for the next attempt", async () => {
    await add("a");
    await add("b");
    await add("c");
    const { send, sent } = server({ b: { kind: "retry" } });
    expect(await syncEntries({ userId: "u1", send })).toBe(1);
    expect(sent).toEqual(["a", "b"]);
    expect(getQueue().map((e) => e.id)).toEqual(["b", "c"]);
    expect(getQueue().every((e) => e.status === "pending")).toBe(true);
  });

  it("treats a send that throws like a connection problem", async () => {
    await add("a");
    const send: Send = async () => {
      throw new Error("boom");
    };
    expect(await syncEntries({ userId: "u1", send })).toBe(0);
    expect(getQueue()).toHaveLength(1);
  });

  it("marks a rejected entry as failed, keeps it, and carries on with the others", async () => {
    await add("a");
    await add("b");
    await add("c");
    const error = { code: "invalid_reference", field: "categoryId", status: 400 };
    const { send, sent } = server({ b: { kind: "rejected", error } });

    expect(await syncEntries({ userId: "u1", send })).toBe(2);

    expect(sent).toEqual(["a", "b", "c"]);
    const [left, ...rest] = getQueue();
    expect(rest).toEqual([]);
    expect(left).toMatchObject({ id: "b", status: "failed", error });
  });

  it("does not send a failed entry again until it was edited", async () => {
    await add("a");
    const rejected = server({ a: { kind: "rejected", error: { code: "x", status: 400 } } });
    await syncEntries({ userId: "u1", send: rejected.send });
    const again = server();
    await syncEntries({ userId: "u1", send: again.send });
    expect(again.sent).toEqual([]);
    expect(getQueue()).toHaveLength(1);
  });

  it("keeps everything and asks for a new sign-in on 401", async () => {
    await add("a");
    await add("b");
    const { send, sent } = server({ a: { kind: "unauthorized" } });
    expect(await syncEntries({ userId: "u1", send })).toBe(0);
    expect(sent).toEqual(["a"]);
    expect(getQueue()).toHaveLength(2);
    expect(getSyncStatus().needsSignIn).toBe(true);

    // After signing in again the next attempt goes through and the prompt is gone.
    await syncEntries({ userId: "u1", send: server().send });
    expect(getSyncStatus().needsSignIn).toBe(false);
    expect(getQueue()).toEqual([]);
  });

  it("sends an entry twice without harm: the second answer is just another ok", async () => {
    await add("a");
    let calls = 0;
    const send: Send = async () => {
      calls += 1;
      // The first answer got lost on the way; the entry was sent again with the same id.
      return calls === 1 ? { kind: "retry" } : { kind: "ok" };
    };
    await syncEntries({ userId: "u1", send });
    expect(getQueue()).toHaveLength(1);
    await syncEntries({ userId: "u1", send });
    expect(getQueue()).toEqual([]);
  });
});

describe("startSync", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends at once, when the browser comes online, and while entries wait", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    await add("a");
    let online = false;
    const { send, sent } = server();
    const runner = startSync({
      userId: "u1",
      send,
      isOnline: () => online,
      intervalMs: 30_000,
    });
    await runner.trigger();
    expect(sent).toEqual([]); // offline: nothing is attempted

    online = true;
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(sent).toEqual(["a"]));

    await add("b");
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.waitFor(() => expect(sent).toEqual(["a", "b"]));
    runner.stop();
  });

  it("runs one attempt at a time and repeats once if triggered meanwhile", async () => {
    await add("a");
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sent: string[] = [];
    const send: Send = async (entry) => {
      sent.push(entry.id);
      await gate;
      return { kind: "ok" };
    };
    const runner = startSync({ userId: "u1", send, isOnline: () => true, intervalMs: 60_000 });
    await vi.waitFor(() => expect(sent).toEqual(["a"]));
    expect(getSyncStatus().running).toBe(true);
    const second = runner.trigger();
    const third = runner.trigger();
    await add("b");
    release();
    await Promise.all([second, third]);
    expect(sent).toEqual(["a", "b"]);
    expect(getSyncStatus().running).toBe(false);
    runner.stop();
  });
});
