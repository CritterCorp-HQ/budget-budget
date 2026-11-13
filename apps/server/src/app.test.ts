import { describe, expect, it, vi } from "vitest";
import { createApp } from "./app.ts";
import type { Database } from "./db/client.ts";
import { UpdaterClient } from "./system/updater-client.ts";

function fakeDb(execute: () => Promise<unknown>) {
  return { execute } as unknown as Database;
}

describe("app", () => {
  it("reports health", async () => {
    const app = createApp({ db: fakeDb(async () => []), version: "1.2.3" });
    const res = await app.request("/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", version: "1.2.3" });
  });

  it("reports degraded health when the database is unreachable", async () => {
    const app = createApp({
      db: fakeDb(() => Promise.reject(new Error("ECONNREFUSED"))),
      version: "1.2.3",
    });
    expect((await app.request("/api/health")).status).toBe(503);
  });

  it("answers unknown API routes with 404 instead of the SPA shell", async () => {
    const app = createApp({ db: fakeDb(async () => []), version: "x", webDist: "/nonexistent" });
    const res = await app.request("/api/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });
});

describe("admin system API", () => {
  const status = {
    state: "idle",
    current: { imageId: "sha256:a", version: "main@a", createdAt: "" },
    available: null,
    lastCheckedAt: null,
    lastError: null,
    lastUpdate: null,
    log: [],
  };

  it("says when no updater is configured", async () => {
    const app = createApp({ db: fakeDb(async () => []), version: "main@a" });
    const res = await app.request("/api/admin/system");
    expect(await res.json()).toEqual({ version: "main@a", updater: { kind: "unconfigured" } });
  });

  it("proxies to the updater with the shared token", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(status));
    const updater = new UpdaterClient("http://updater:8080/", "token", { fetch });
    const app = createApp({ db: fakeDb(async () => []), version: "main@a", updater });

    const res = await app.request("/api/admin/system/update", { method: "POST" });

    expect(await res.json()).toEqual({ version: "main@a", updater: { kind: "ok", status } });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe("http://updater:8080/update");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({ authorization: "Bearer token" });
  });

  it("reports an unreachable updater instead of failing", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new TypeError("ECONNREFUSED"));
    const updater = new UpdaterClient("http://updater:8080", "token", { fetch });
    const app = createApp({ db: fakeDb(async () => []), version: "main@a", updater });

    const body = (await (await app.request("/api/admin/system")).json()) as {
      updater: { kind: string };
    };
    expect(body.updater.kind).toBe("unreachable");
  });
});
