import { describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import type { Database } from "./db/client.ts";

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
