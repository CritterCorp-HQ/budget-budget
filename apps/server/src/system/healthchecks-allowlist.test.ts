import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestApp, createTestDatabase } from "../test/harness.ts";
import { createWorld, json } from "../test/world.ts";
import { loadPingPolicy, MAX_ALLOWLIST_ENTRIES } from "./healthchecks-allowlist.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

interface Entry {
  id: string;
  kind: "host" | "network";
  value: string;
}
const PATH = "/admin/healthchecks/allowlist";

describe("Healthchecks allowlist API", () => {
  it("is for the instance owner only", async () => {
    const w = await createWorld(database);
    const { client } = createTestApp(database.db);
    expect((await client().get(PATH)).status).toBe(401);
    expect((await client().post(PATH, { value: "hc.lan" })).status).toBe(401);
    for (const person of [w.editor, w.viewer]) {
      expect((await person.get(PATH)).status).toBe(403);
      expect((await person.post(PATH, { value: "hc.lan" })).status).toBe(403);
      expect((await person.delete(`${PATH}/00000000-0000-4000-8000-000000000000`)).status).toBe(
        403,
      );
    }
    expect(await json(await w.owner.get(PATH))).toEqual({ entries: [] });
  });

  it("adds normalized entries, lists them and removes them", async () => {
    const w = await createWorld(database);
    const added = await w.owner.post(PATH, { value: "  Healthchecks.Home.LAN. " });
    expect(added.status).toBe(201);
    const host = (await json<{ entry: Entry }>(added)).entry;
    expect(host).toMatchObject({ kind: "host", value: "healthchecks.home.lan" });
    const network = (
      await json<{ entry: Entry }>(await w.owner.post(PATH, { value: "192.168.1.77/24" }))
    ).entry;
    expect(network).toMatchObject({ kind: "network", value: "192.168.1.0/24" });

    const { entries } = await json<{ entries: Entry[] }>(await w.owner.get(PATH));
    expect(entries.map((e) => e.value)).toEqual(["healthchecks.home.lan", "192.168.1.0/24"]);

    expect((await w.owner.delete(`${PATH}/${host.id}`)).status).toBe(204);
    expect((await w.owner.delete(`${PATH}/${host.id}`)).status).toBe(404);
    expect((await w.owner.delete(`${PATH}/not-a-uuid`)).status).toBe(404);
    expect((await json<{ entries: Entry[] }>(await w.owner.get(PATH))).entries).toHaveLength(1);
  });

  it("explains why an entry is refused", async () => {
    const w = await createWorld(database);
    const reasons: [string, string][] = [
      ["", "empty"],
      ["0.0.0.0/0", "too_broad"],
      ["8.8.8.8", "too_broad"],
      ["169.254.169.254", "too_broad"],
      ["::ffff:192.168.1.1", "use_ipv4_form"],
      ["*.example.com", "invalid"],
      ["http://hc.lan", "invalid"],
      ["hc.lan:8000", "invalid"],
    ];
    for (const [value, reason] of reasons) {
      const res = await w.owner.post(PATH, { value });
      expect(res.status, value).toBe(400);
      expect(await json(res), value).toEqual({ error: "invalid_entry", reason });
    }
    expect((await w.owner.post(PATH, {})).status).toBe(400);
    expect((await json<{ entries: Entry[] }>(await w.owner.get(PATH))).entries).toEqual([]);
  });

  it("refuses duplicates, also in another spelling, and too many entries", async () => {
    const w = await createWorld(database);
    expect((await w.owner.post(PATH, { value: "hc.lan" })).status).toBe(201);
    for (const value of ["HC.LAN", "hc.lan."]) {
      const res = await w.owner.post(PATH, { value });
      expect(res.status).toBe(409);
      expect(await json(res)).toEqual({ error: "duplicate_entry" });
    }
    for (let i = 1; i < MAX_ALLOWLIST_ENTRIES; i += 1) {
      expect((await w.owner.post(PATH, { value: `10.0.${i}.0/24` })).status).toBe(201);
    }
    const res = await w.owner.post(PATH, { value: "10.1.0.0/24" });
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ error: "too_many_entries" });
  });

  it("feeds the policy that pings are checked against", async () => {
    const w = await createWorld(database);
    await w.owner.post(PATH, { value: "hc.lan" });
    await w.owner.post(PATH, { value: "192.168.1.0/24" });
    const policy = await loadPingPolicy(database.db);
    expect([...policy.hosts]).toEqual(["hc.lan"]);
    expect(policy.networks).toHaveLength(1);
  });
});
