import { afterEach, describe, expect, it, vi } from "vitest";
import type { QueuedEntry } from "./queue.ts";
import { createBody, sendEntry } from "./send.ts";

const entry = (input: Partial<QueuedEntry["input"]> = {}): QueuedEntry => ({
  id: "2d1f6e0e-6a39-4c58-a1b6-0c2f4b0e9d11",
  userId: "u1",
  workspaceId: "b1",
  createdAt: 1,
  status: "pending",
  input: {
    accountId: "acc-1",
    date: "2026-12-12",
    amount: -450,
    payeeName: "Bäcker",
    transferAccountId: null,
    categoryId: "cat-1",
    memo: "Brot",
    ...input,
  },
});

const reply = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function stubFetch(...responses: (Response | Error)[]) {
  const fetchMock = vi.fn(async (_url: unknown, _init?: RequestInit) => {
    const next = responses.shift();
    if (!next) throw new Error("unexpected request");
    if (next instanceof Error) throw next;
    return next;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
const requests = (mock: ReturnType<typeof stubFetch>) =>
  mock.mock.calls.map(([url, init]) => ({
    url: String(url),
    method: (init as RequestInit | undefined)?.method,
    body: JSON.parse(String((init as RequestInit | undefined)?.body)),
  }));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createBody", () => {
  it("sends the entry's id as the transaction's id", () => {
    expect(createBody(entry())).toEqual({
      id: "2d1f6e0e-6a39-4c58-a1b6-0c2f4b0e9d11",
      accountId: "acc-1",
      date: "2026-12-12",
      amount: -450,
      cleared: false,
      categoryId: "cat-1",
      memo: "Brot",
      payeeName: "Bäcker",
    });
  });

  it("sends a transfer without a payee, and split lines", () => {
    const transfer = createBody(entry({ transferAccountId: "acc-2", payeeName: null }));
    expect(transfer).toMatchObject({ transferAccountId: "acc-2" });
    expect(transfer).not.toHaveProperty("payeeName");

    const split = createBody(
      entry({ categoryId: null, splits: [{ amount: -450, categoryId: "c", memo: "" }] }),
    );
    expect(split).toMatchObject({ splits: [{ amount: -450, categoryId: "c", memo: "" }] });
  });
});

describe("sendEntry", () => {
  it("is done with a 201, and also with a 200 for an entry the server already has", async () => {
    stubFetch(reply(201, { id: "x" }));
    expect(await sendEntry(entry())).toEqual({ kind: "ok" });
    stubFetch(reply(200, { id: "x" }));
    expect(await sendEntry(entry())).toEqual({ kind: "ok" });
  });

  it("posts to the entry's budget and sets the tags afterwards", async () => {
    const mock = stubFetch(reply(201), reply(200));
    expect(await sendEntry(entry({ tagIds: ["t1", "t2"] }))).toEqual({ kind: "ok" });
    const [create, tags] = requests(mock);
    expect(create).toMatchObject({ url: "/api/workspaces/b1/transactions", method: "POST" });
    expect(tags).toEqual({
      url: "/api/workspaces/b1/transactions/2d1f6e0e-6a39-4c58-a1b6-0c2f4b0e9d11/tags",
      method: "PUT",
      body: { tagIds: ["t1", "t2"] },
    });
  });

  it("does not touch the tags endpoint without tags", async () => {
    const mock = stubFetch(reply(201));
    await sendEntry(entry());
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it("asks for a new sign-in on 401", async () => {
    stubFetch(reply(401, { error: "unauthorized" }));
    expect(await sendEntry(entry())).toEqual({ kind: "unauthorized" });
  });

  it("rejects what the server refuses, with its reason", async () => {
    stubFetch(reply(400, { error: "invalid_reference", field: "categoryId" }));
    expect(await sendEntry(entry())).toEqual({
      kind: "rejected",
      error: { code: "invalid_reference", field: "categoryId", status: 400 },
    });
    stubFetch(reply(409, { error: "account_closed" }));
    expect(await sendEntry(entry())).toEqual({
      kind: "rejected",
      error: { code: "account_closed", status: 409 },
    });
    stubFetch(reply(403, { error: "forbidden" }));
    expect(await sendEntry(entry())).toMatchObject({ kind: "rejected", error: { status: 403 } });
  });

  it("falls back to the status when the answer has no error code", async () => {
    stubFetch(new Response("nope", { status: 400 }));
    expect(await sendEntry(entry())).toEqual({
      kind: "rejected",
      error: { code: "http_400", status: 400 },
    });
  });

  it("retries later on no connection and on server trouble", async () => {
    stubFetch(new TypeError("Failed to fetch"));
    expect(await sendEntry(entry())).toEqual({ kind: "retry" });
    for (const status of [500, 502, 503, 504, 429]) {
      stubFetch(reply(status));
      expect(await sendEntry(entry())).toEqual({ kind: "retry" });
    }
  });

  it("keeps the entry (and fails when it is tried again) if only the tags were refused", async () => {
    stubFetch(reply(201), reply(400, { error: "invalid_request" }));
    expect(await sendEntry(entry({ tagIds: ["gone"] }))).toMatchObject({
      kind: "rejected",
      error: { code: "invalid_request" },
    });
  });
});
