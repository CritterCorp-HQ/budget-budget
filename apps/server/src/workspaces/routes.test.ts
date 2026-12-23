import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { categories, workspaceMembers } from "../db/schema.ts";
import { createTestApp, createTestDatabase, type TestClient } from "../test/harness.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

const json = async <T = Record<string, unknown>>(res: Response) => (await res.json()) as T;

/** Owner plus helpers to add people to a budget through the real invitation flow. */
async function world() {
  const { client } = createTestApp(database.db);
  const owner = client();
  await owner.signUp("owner@example.com", "Olga");
  const budget = await json<{ id: string }>(await owner.post("/workspaces", { name: "Home" }));

  async function join(role: "owner" | "editor" | "viewer", email: string): Promise<TestClient> {
    const invite = await json<{ url: string }>(
      await owner.post(`/workspaces/${budget.id}/invitations`, { role }),
    );
    const person = client();
    const res = await person.post(`/invitations/${invite.url.split("/").pop()}/sign-up`, {
      name: email.split("@")[0],
      email,
      password: "correct horse battery",
    });
    expect(res.status).toBe(201);
    return person;
  }
  const userId = async (c: TestClient) =>
    (await json<{ user: { id: string } }>(await c.get("/me"))).user.id;

  return { client, owner, budget, join, userId };
}

describe("creating workspaces", () => {
  it("makes the creator owner and creates the income category in one go", async () => {
    const { owner } = await world();
    const res = await owner.post("/workspaces", { name: "Trip" });
    expect(res.status).toBe(201);
    const created = await json<{ id: string }>(res);
    expect(created).toMatchObject({ name: "Trip", role: "owner" });
    expect(await json(await owner.get(`/workspaces/${created.id}/budget-settings`))).toEqual({
      currency: "EUR",
      method: "zero_based_envelope",
      expectedInflation: 2_000_000,
      inflationRegion: "DEU",
    });

    const rows = await database.db
      .select()
      .from(categories)
      .where(eq(categories.workspaceId, created.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "income", groupId: null, name: "Ready to Assign" });
  });

  it("trims the name and validates the input", async () => {
    const { owner } = await world();
    expect(await json(await owner.post("/workspaces", { name: "  Fun  " }))).toMatchObject({
      name: "Fun",
    });
    expect((await owner.post("/workspaces", { name: "" })).status).toBe(400);
  });

  it("lists only my workspaces, with my role", async () => {
    const { owner, join, client } = await world();
    const viewer = await join("viewer", "viewer@example.com");
    expect(await json(await owner.get("/workspaces"))).toMatchObject([
      { name: "Home", role: "owner" },
    ]);
    expect(await json(await viewer.get("/workspaces"))).toMatchObject([
      { name: "Home", role: "viewer" },
    ]);
    // Someone else's workspaces don't show up for the viewer.
    await owner.post("/workspaces", { name: "Private" });
    expect(await json<unknown[]>(await viewer.get("/workspaces"))).toHaveLength(1);
    expect(client()).toBeDefined();
  });

  it("is rolled back completely if the income category can't be created", async () => {
    const { owner } = await world();
    // Make the category insert fail, then verify no half-created budget is left behind.
    await database.client.exec(
      "alter table categories add constraint boom check (name <> 'Ready to Assign') not valid",
    );
    const before = await json<unknown[]>(await owner.get("/workspaces"));
    const res = await owner.post("/workspaces", { name: "Doomed" });
    await database.client.exec("alter table categories drop constraint boom");
    expect(res.status).toBe(500);
    expect(await json<unknown[]>(await owner.get("/workspaces"))).toHaveLength(before.length);
  });
});

describe("budget roles", () => {
  it("answers 404 to non-members and malformed ids", async () => {
    const { client, budget, owner } = await world();
    const stranger = client();
    // Second person with their own account (the instance is closed, so via invitation elsewhere).
    const other = await owner.post("/workspaces", { name: "Other" });
    const invite = await json<{ url: string }>(
      await owner.post(`/workspaces/${(await json<{ id: string }>(other)).id}/invitations`, {}),
    );
    await stranger.post(`/invitations/${invite.url.split("/").pop()}/sign-up`, {
      name: "Stan",
      email: "stan@example.com",
      password: "correct horse battery",
    });

    for (const [method, path] of [
      ["GET", `/workspaces/${budget.id}`],
      ["PATCH", `/workspaces/${budget.id}`],
      ["DELETE", `/workspaces/${budget.id}`],
      ["GET", `/workspaces/${budget.id}/members`],
      ["POST", `/workspaces/${budget.id}/invitations`],
      ["GET", "/workspaces/not-a-uuid"],
      ["GET", "/workspaces/00000000-0000-4000-8000-000000000000"],
    ] as const) {
      expect(
        (await stranger.request(method, path, { name: "x" })).status,
        `${method} ${path}`,
      ).toBe(404);
    }
    expect(await json(await owner.get(`/workspaces/${budget.id}`))).toMatchObject({
      role: "owner",
    });
  });

  it("lets viewers read but not write; editors still can't administer", async () => {
    const { owner, budget, join } = await world();
    const viewer = await join("viewer", "viewer@example.com");
    const editor = await join("editor", "editor@example.com");

    expect((await viewer.get(`/workspaces/${budget.id}`)).status).toBe(200);
    expect((await viewer.get(`/workspaces/${budget.id}/members`)).status).toBe(200);
    for (const person of [viewer, editor]) {
      expect((await person.patch(`/workspaces/${budget.id}`, { name: "Mine now" })).status).toBe(
        403,
      );
      expect((await person.delete(`/workspaces/${budget.id}`)).status).toBe(403);
      expect((await person.post(`/workspaces/${budget.id}/invitations`, {})).status).toBe(403);
      expect((await person.get(`/workspaces/${budget.id}/invitations`)).status).toBe(403);
    }
    expect(await json(await owner.get(`/workspaces/${budget.id}`))).toMatchObject({ name: "Home" });
  });

  it("lets owners rename and delete", async () => {
    const { owner, budget } = await world();
    expect(
      await json(await owner.patch(`/workspaces/${budget.id}`, { name: "Casa" })),
    ).toMatchObject({
      name: "Casa",
    });
    expect((await owner.delete(`/workspaces/${budget.id}`)).status).toBe(204);
    expect((await owner.get(`/workspaces/${budget.id}`)).status).toBe(404);
    // Everything that belonged to the budget is gone with it.
    expect(await database.db.select().from(categories)).toHaveLength(0);
  });
});

describe("members", () => {
  it("are listed with roles", async () => {
    const { owner, budget, join } = await world();
    await join("editor", "editor@example.com");
    const members = await json<{ email: string; role: string }[]>(
      await owner.get(`/workspaces/${budget.id}/members`),
    );
    expect(members.map((m) => [m.email, m.role])).toEqual([
      ["owner@example.com", "owner"],
      ["editor@example.com", "editor"],
    ]);
  });

  it("can have their role changed by owners only", async () => {
    const { owner, budget, join, userId } = await world();
    const editor = await join("editor", "editor@example.com");
    const editorId = await userId(editor);

    expect(
      (await editor.patch(`/workspaces/${budget.id}/members/${editorId}`, { role: "owner" }))
        .status,
    ).toBe(403);
    expect(
      (await owner.patch(`/workspaces/${budget.id}/members/${editorId}`, { role: "viewer" }))
        .status,
    ).toBe(200);
    expect((await editor.patch(`/workspaces/${budget.id}`, { name: "x" })).status).toBe(403);
    expect(
      (await owner.patch(`/workspaces/${budget.id}/members/nobody`, { role: "viewer" })).status,
    ).toBe(404);
    expect(
      (await owner.patch(`/workspaces/${budget.id}/members/${editorId}`, { role: "boss" })).status,
    ).toBe(400);
  });

  it("keep at least one owner", async () => {
    const { owner, budget, join, userId } = await world();
    const ownerId = await userId(owner);
    const path = `/workspaces/${budget.id}/members/${ownerId}`;

    expect((await owner.patch(path, { role: "editor" })).status).toBe(409);
    expect((await owner.delete(path)).status).toBe(409);

    // With a second owner, the first may step down or leave.
    const second = await join("owner", "second@example.com");
    expect((await owner.patch(path, { role: "editor" })).status).toBe(200);
    // Now the second owner is the last one.
    const secondPath = `/workspaces/${budget.id}/members/${await userId(second)}`;
    expect((await second.delete(secondPath)).status).toBe(409);
    expect((await second.patch(secondPath, { role: "viewer" })).status).toBe(409);
  });

  it("can be removed by owners, or leave on their own", async () => {
    const { owner, budget, join, userId } = await world();
    const editor = await join("editor", "editor@example.com");
    const viewer = await join("viewer", "viewer@example.com");
    const editorId = await userId(editor);
    const viewerId = await userId(viewer);

    // Not allowed to remove somebody else without being owner.
    expect((await viewer.delete(`/workspaces/${budget.id}/members/${editorId}`)).status).toBe(403);
    // Leaving is.
    expect((await viewer.delete(`/workspaces/${budget.id}/members/${viewerId}`)).status).toBe(204);
    expect((await viewer.get(`/workspaces/${budget.id}`)).status).toBe(404);
    // Owners remove others.
    expect((await owner.delete(`/workspaces/${budget.id}/members/${editorId}`)).status).toBe(204);
    expect((await editor.get(`/workspaces/${budget.id}`)).status).toBe(404);
    expect((await owner.delete(`/workspaces/${budget.id}/members/${editorId}`)).status).toBe(404);
  });
});

describe("invitations", () => {
  it("are created by owners, listed without their token and revocable", async () => {
    const { owner, budget } = await world();
    const res = await owner.post(`/workspaces/${budget.id}/invitations`, {
      role: "viewer",
      email: "Gerd@Example.com",
    });
    expect(res.status).toBe(201);
    const created = await json<{ id: string; url: string; expiresAt: string }>(res);
    expect(created.url).toMatch(/^http:\/\/localhost:3000\/invite\/[\w-]{40,}$/);
    const days = (new Date(created.expiresAt).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThanOrEqual(7);

    const listed = await json<Record<string, unknown>[]>(
      await owner.get(`/workspaces/${budget.id}/invitations`),
    );
    expect(listed).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(created.url.split("/").pop());

    // Only the hash is stored.
    const stored = await database.client.query<{ token_hash: string }>(
      "select token_hash from invitations",
    );
    expect(created.url).not.toContain(stored.rows[0]?.token_hash);

    expect((await owner.delete(`/workspaces/${budget.id}/invitations/${created.id}`)).status).toBe(
      204,
    );
    expect(
      (await owner.get(`/workspaces/${budget.id}/invitations`).then(json)) as unknown[],
    ).toEqual([]);
    expect((await owner.delete(`/workspaces/${budget.id}/invitations/${created.id}`)).status).toBe(
      404,
    );
  });

  describe("of someone who may no longer invite", () => {
    const open = async (c: TestClient, workspaceId: string) =>
      (await json<unknown[]>(await c.get(`/workspaces/${workspaceId}/invitations`))).length;
    const inviteAs = async (c: TestClient, workspaceId: string) =>
      (await json<{ url: string }>(await c.post(`/workspaces/${workspaceId}/invitations`, {}))).url
        .split("/")
        .pop();

    it("stop working when their creator is removed", async () => {
      const { owner, budget, join, userId } = await world();
      const second = await join("owner", "second@example.com");
      const token = await inviteAs(second, budget.id);
      const keep = await inviteAs(owner, budget.id);
      expect(await open(owner, budget.id)).toBe(2);

      await owner.delete(`/workspaces/${budget.id}/members/${await userId(second)}`);
      expect(await open(owner, budget.id)).toBe(1);
      expect((await owner.get(`/invitations/${token}`)).status).toBe(404);
      expect((await owner.get(`/invitations/${keep}`)).status).toBe(200);
    });

    it("stop working when their creator is demoted", async () => {
      const { owner, budget, join, userId } = await world();
      const second = await join("owner", "second@example.com");
      const token = await inviteAs(second, budget.id);
      await owner.patch(`/workspaces/${budget.id}/members/${await userId(second)}`, {
        role: "editor",
      });
      expect(await open(owner, budget.id)).toBe(0);
      expect((await owner.get(`/invitations/${token}`)).status).toBe(404);
    });

    it("stop working when their creator leaves on their own", async () => {
      const { owner, budget, join, userId } = await world();
      const second = await join("owner", "second@example.com");
      await inviteAs(second, budget.id);
      await second.delete(`/workspaces/${budget.id}/members/${await userId(second)}`);
      expect(await open(owner, budget.id)).toBe(0);
    });

    it("are refused on acceptance even if one was left behind", async () => {
      const { owner, budget, join, userId, client } = await world();
      const second = await join("owner", "second@example.com");
      const token = await inviteAs(second, budget.id);
      // Simulates a race: the membership vanishes without the invitations being revoked.
      await database.db
        .delete(workspaceMembers)
        .where(eq(workspaceMembers.userId, await userId(second)));
      expect((await owner.get(`/invitations/${token}`)).status).toBe(404);
      const guest = client();
      const res = await guest.post(`/invitations/${token}/sign-up`, {
        name: "Gerd",
        email: "gerd@example.com",
        password: "correct horse battery",
      });
      expect(res.status).toBe(404);
    });

    it("show who created them", async () => {
      const { owner, budget } = await world();
      await inviteAs(owner, budget.id);
      const [listed] = await json<{ createdByName: string }[]>(
        await owner.get(`/workspaces/${budget.id}/invitations`),
      );
      expect(listed?.createdByName).toBe("Olga");
    });
  });

  it("restricted to an email only work for that address, case-insensitively", async () => {
    const { owner, budget, client } = await world();
    const invite = await json<{ url: string }>(
      await owner.post(`/workspaces/${budget.id}/invitations`, { email: "Gerd@Example.com" }),
    );
    const guest = client();
    const res = await guest.post(`/invitations/${invite.url.split("/").pop()}/sign-up`, {
      name: "Gerd",
      email: "gerd@example.com",
      password: "correct horse battery",
    });
    expect(res.status).toBe(201);
  });
});
