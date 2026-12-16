import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TransactionInput } from "../routes/accounts/queries.ts";
import { forgetUser, setCurrentUser } from "./cache.ts";
import { closeDb } from "./db.ts";
import { useEnterTransaction } from "./hooks.ts";
import { getQueue, loadQueue } from "./queue.ts";

const input: TransactionInput = {
  accountId: "acc-1",
  date: "2026-12-12",
  amount: -450,
  payeeName: "Bäcker",
  transferAccountId: null,
  categoryId: null,
  memo: "Brot",
  repeat: null,
  tagIds: ["t1"],
};

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const onError = vi.fn();
  const { result } = renderHook(() => useEnterTransaction("b1"), { wrapper });
  return { enter: () => result.current.mutate(input, { onError }), onError };
}

const created = (id: string) =>
  new Response(JSON.stringify({ id }), {
    status: 201,
    headers: { "content-type": "application/json" },
  });
const bodyOf = (fetchMock: ReturnType<typeof vi.fn>, call: number) =>
  JSON.parse(String(((fetchMock.mock.calls[call]?.[1] ?? {}) as RequestInit).body));

beforeEach(async () => {
  await closeDb();
  globalThis.indexedDB = new IDBFactory();
  await loadQueue();
  setCurrentUser("u1");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  forgetUser();
});

describe("useEnterTransaction", () => {
  it("online: saves right away under a client-generated id and queues nothing", async () => {
    const fetchMock = vi.fn(async () => created("x"));
    vi.stubGlobal("fetch", fetchMock);
    const { enter, onError } = setup();
    enter();
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2)); // POST, tags
    expect(bodyOf(fetchMock, 0).id).toMatch(/^[0-9a-f-]{36}$/);
    expect(getQueue()).toEqual([]);
    expect(onError).not.toHaveBeenCalled();
  });

  it("offline: goes straight into the queue without a request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const { enter, onError } = setup();
    enter();
    await waitFor(() => expect(getQueue()).toHaveLength(1));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getQueue()[0]).toMatchObject({
      userId: "u1",
      workspaceId: "b1",
      status: "pending",
      input: { amount: -450, payeeName: "Bäcker", tagIds: ["t1"] },
    });
    expect(getQueue()[0]?.input).not.toHaveProperty("repeat");
    expect(onError).not.toHaveBeenCalled();
  });

  it("lost connection on the way: queued under the id the request carried", async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    vi.stubGlobal("fetch", fetchMock);
    const { enter, onError } = setup();
    enter();
    await waitFor(() => expect(getQueue()).toHaveLength(1));
    expect(getQueue()[0]?.id).toBe(bodyOf(fetchMock, 0).id);
    expect(onError).not.toHaveBeenCalled();
  });

  it("a refusal by the server is an error for the form, not a queue entry", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "invalid_reference" }), {
            status: 400,
            headers: { "content-type": "application/json" },
          }),
      ),
    );
    const { enter, onError } = setup();
    enter();
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(getQueue()).toEqual([]);
  });

  it("reports an error when it can neither be saved nor queued", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    forgetUser();
    const { enter, onError } = setup();
    enter();
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(getQueue()).toEqual([]);
  });
});
