import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { DockerOps } from "./docker.ts";
import { createUpdaterServer } from "./server.ts";
import { Updater } from "./updater.ts";

const servers: ReturnType<typeof createUpdaterServer>[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

async function start() {
  const updater = new Updater({} as DockerOps, {
    appService: "app",
    updaterService: "updater",
    dbService: "db",
    dbUser: "budget",
    dbName: "budget",
    dataDir: "/nonexistent",
    envFile: "/nonexistent/.env",
    keepBackups: 1,
    pull: false,
    verifier: null,
    healthTimeoutMs: 1,
    pollIntervalMs: 1,
  });
  const server = createUpdaterServer(updater, "secret-token");
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("updater server", () => {
  it("serves /health without auth", async () => {
    const res = await fetch(`${await start()}/health`);
    expect(res.status).toBe(200);
  });

  it("requires the token for everything else", async () => {
    const base = await start();
    expect((await fetch(`${base}/status`)).status).toBe(401);
    expect(
      (await fetch(`${base}/status`, { headers: { authorization: "Bearer wrong" } })).status,
    ).toBe(401);
    const ok = await fetch(`${base}/status`, { headers: { authorization: "Bearer secret-token" } });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ state: "idle", current: null });
  });

  it("rejects unknown channels", async () => {
    const res = await fetch(`${await start()}/channel`, {
      method: "POST",
      headers: { authorization: "Bearer secret-token" },
      body: JSON.stringify({ channel: "nightly" }),
    });
    expect(res.status).toBe(400);
  });
});
