import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "./db/client.ts";
import { UpdaterClient } from "./system/updater-client.ts";
import { createTestApp, createTestDatabase } from "./test/harness.ts";

function fakeDb(execute: () => Promise<unknown>) {
  return { execute } as unknown as Database;
}

describe("app", () => {
  it("reports health without a session", async () => {
    const { app } = createTestApp(
      fakeDb(async () => []),
      { version: "1.2.3" },
    );
    const res = await app.request("/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", version: "1.2.3" });
  });

  it("reports degraded health when the database is unreachable", async () => {
    const { app } = createTestApp(fakeDb(() => Promise.reject(new Error("ECONNREFUSED"))));
    expect((await app.request("/api/health")).status).toBe(503);
  });

  it("answers unknown API routes with 404 instead of the SPA shell", async () => {
    const { app } = createTestApp(
      fakeDb(async () => []),
      { webDist: "/nonexistent" },
    );
    const res = await app.request("/api/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it("serves the installable app (manifest, service worker) and the shell for app routes", async () => {
    // What `vite build` with vite-plugin-pwa writes (ADR 0030), reduced to the files that matter.
    const dist = mkdtempSync(join(tmpdir(), "bb-web-"));
    try {
      writeFileSync(join(dist, "index.html"), "<!doctype html><title>shell</title>");
      writeFileSync(join(dist, "manifest.webmanifest"), JSON.stringify({ name: "Budget Budget" }));
      writeFileSync(join(dist, "sw.js"), "self.addEventListener('fetch', () => {});");
      const { app } = createTestApp(
        fakeDb(async () => []),
        { webDist: dist },
      );

      const manifest = await app.request("/manifest.webmanifest");
      expect(manifest.status).toBe(200);
      expect(manifest.headers.get("content-type")).toContain("application/manifest+json");
      const worker = await app.request("/sw.js");
      expect(worker.status).toBe(200);
      expect(worker.headers.get("content-type")).toContain("javascript");
      // The service worker and manifest must stay revalidated, or an update is never noticed.
      for (const res of [manifest, worker]) {
        expect(res.headers.get("cache-control") ?? "").not.toMatch(/immutable|max-age=\d{3,}/);
      }
      // A deep link (installed app, reload) gets the shell, an API path never does.
      expect(await (await app.request("/workspaces/abc/accounts")).text()).toContain("shell");
      expect((await app.request("/api/nope")).status).toBe(404);
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  });
});

describe("admin system API", () => {
  const status = {
    state: "idle",
    channel: "dev",
    channelBlocker: null,
    current: { imageId: "sha256:a", version: "main@a", createdAt: "" },
    available: null,
    behind: null,
    verification: { enabled: true, rejected: null },
    lastCheckedAt: null,
    lastError: null,
    lastUpdate: null,
    log: [],
  };

  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  beforeAll(async () => {
    database = await createTestDatabase();
  });
  afterAll(() => database.close());
  beforeEach(() => database.reset());

  /** An app with a signed-in instance owner. */
  async function ownerApp(updater?: UpdaterClient) {
    const { client } = createTestApp(database.db, { version: "main@a", updater });
    const owner = client();
    expect((await owner.signUp("owner@example.com")).status).toBe(200);
    return owner;
  }

  it("says when no updater is configured", async () => {
    const owner = await ownerApp();
    const res = await owner.get("/admin/system");
    expect(await res.json()).toEqual({ version: "main@a", updater: { kind: "unconfigured" } });
  });

  it("proxies to the updater with the shared token", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(status));
    const updater = new UpdaterClient("http://updater:8080/", "token", { fetch });
    const owner = await ownerApp(updater);

    const res = await owner.post("/admin/system/update");

    expect(await res.json()).toEqual({ version: "main@a", updater: { kind: "ok", status } });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe("http://updater:8080/update");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({ authorization: "Bearer token" });
  });

  it("switches the update channel", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(status));
    const updater = new UpdaterClient("http://updater:8080", "token", { fetch });
    const owner = await ownerApp(updater);

    expect((await owner.post("/admin/system/channel", { channel: "nightly" })).status).toBe(400);
    const res = await owner.post("/admin/system/channel", { channel: "stable" });

    expect(await res.json()).toEqual({ version: "main@a", updater: { kind: "ok", status } });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe("http://updater:8080/channel");
    expect(init?.body).toBe(JSON.stringify({ channel: "stable" }));
  });

  it("reports an unreachable updater instead of failing", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new TypeError("ECONNREFUSED"));
    const updater = new UpdaterClient("http://updater:8080", "token", { fetch });
    const owner = await ownerApp(updater);

    const body = (await (await owner.get("/admin/system")).json()) as {
      updater: { kind: string };
    };
    expect(body.updater.kind).toBe("unreachable");
  });

  it("requires a session and the instance owner", async () => {
    const owner = await ownerApp();
    const { client } = createTestApp(database.db);
    const anonymous = client();
    expect((await anonymous.get("/admin/system")).status).toBe(401);
    expect((await anonymous.post("/admin/system/update")).status).toBe(401);

    // A regular member (invited) is no instance owner.
    const workspace = (await (await owner.post("/workspaces", { name: "Home" })).json()) as {
      id: string;
    };
    const invite = (await (
      await owner.post(`/workspaces/${workspace.id}/invitations`, {})
    ).json()) as {
      url: string;
    };
    const member = client();
    const token = invite.url.split("/").pop();
    expect(
      (
        await member.post(`/invitations/${token}/sign-up`, {
          name: "Mia",
          email: "mia@example.com",
          password: "correct horse battery",
        })
      ).status,
    ).toBe(201);
    expect((await member.get("/admin/system")).status).toBe(403);
    expect((await member.post("/admin/system/check")).status).toBe(403);
  });
});
