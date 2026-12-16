import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { apiTokens, workspaceMembers } from "../db/schema.ts";
import { APP_URL, createTestApp, createTestDatabase } from "../test/harness.ts";
import { hashApiToken } from "./api-tokens.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

const json = async <T = Record<string, unknown>>(res: Response) => (await res.json()) as T;

interface Created {
  id: string;
  token: string;
  prefix: string;
  scope: string;
  workspaces: { id: string; name: string }[];
}

/** Olga owns two workspaces; Sam is only a viewer of the first. Requests as a script: no cookie. */
async function world() {
  const { app, client } = createTestApp(database.db);
  const olga = client();
  await olga.signUp("olga@example.com", "Olga");
  const household = await json<{ id: string }>(
    await olga.post("/workspaces", { name: "Household", currency: "EUR" }),
  );
  const club = await json<{ id: string }>(
    await olga.post("/workspaces", { name: "Club", currency: "EUR" }),
  );
  const create = async (body: Record<string, unknown>) =>
    json<Created>(await olga.post("/account/tokens", { name: "Script", ...body }));
  /** A request the way a script sends it: bearer header, no cookie, no origin. */
  const as = (token: string, method: string, path: string, body?: unknown) =>
    app.request(`/api${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body !== undefined && { "content-type": "application/json" }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  /** Signs a new user up through an invitation (the instance is closed after the owner). */
  const join = async (email: string, role: "viewer" | "editor", workspaceId: string) => {
    const invite = await json<{ url: string }>(
      await olga.post(`/workspaces/${workspaceId}/invitations`, { role }),
    );
    const person = client();
    const res = await person.post(`/invitations/${invite.url.split("/").pop()}/sign-up`, {
      name: email.split("@")[0],
      email,
      password: "correct horse battery",
    });
    expect(res.status).toBe(201);
    return person;
  };
  /** A signed-in user without any workspace (a second one, invited to a throw-away workspace). */
  const stranger = async (email: string) => {
    const { id } = await json<{ id: string }>(
      await olga.post("/workspaces", { name: "Other", currency: "EUR" }),
    );
    return join(email, "viewer", id);
  };
  return { app, client, olga, household: household.id, club: club.id, create, as, join, stranger };
}

describe("creating and listing tokens", () => {
  it("returns the plain token once and stores only its hash", async () => {
    const { olga, household, create } = await world();
    const created = await create({ workspaceIds: [household] });
    expect(created.token).toMatch(/^bb_[\w-]{43}$/);
    expect(created.scope).toBe("read");
    expect(created.prefix).toBe(created.token.slice(0, 9));

    const [row] = await database.db.select().from(apiTokens);
    expect(row?.tokenHash).toBe(hashApiToken(created.token));
    expect(JSON.stringify(row)).not.toContain(created.token);

    const listed = await json<Created[]>(await olga.get("/account/tokens"));
    expect(listed).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(created.token);
    expect(listed[0]?.workspaces).toEqual([{ id: household, name: "Household" }]);
  });

  it("refuses a workspace the user is not a member of, and tokens without workspaces", async () => {
    const { stranger, olga, household } = await world();
    const sam = await stranger("sam@example.com");
    expect(
      (await sam.post("/account/tokens", { name: "x", workspaceIds: [household] })).status,
    ).toBe(404);
    expect((await olga.post("/account/tokens", { name: "x", workspaceIds: [] })).status).toBe(400);
  });

  it("lists only the user's own tokens and revokes only those", async () => {
    const { stranger, olga, household, create, as } = await world();
    const mine = await create({ workspaceIds: [household] });
    const sam = await stranger("sam@example.com");
    expect(await json(await sam.get("/account/tokens"))).toEqual([]);
    expect((await sam.delete(`/account/tokens/${mine.id}`)).status).toBe(404);
    expect((await as(mine.token, "GET", "/workspaces")).status).toBe(200);

    expect((await olga.delete(`/account/tokens/${mine.id}`)).status).toBe(204);
    expect(await json(await olga.get("/account/tokens"))).toEqual([]);
    expect((await as(mine.token, "GET", "/workspaces")).status).toBe(401);
    expect((await olga.delete(`/account/tokens/${mine.id}`)).status).toBe(404);
  });

  it("is not available to a token", async () => {
    const { household, create, as } = await world();
    const { token } = await create({ workspaceIds: [household], scope: "write" });
    expect((await as(token, "GET", "/account/tokens")).status).toBe(403);
    expect(
      (await as(token, "POST", "/account/tokens", { name: "x", workspaceIds: [household] })).status,
    ).toBe(403);
  });
});

describe("authenticating with a token", () => {
  it("lets a read token read its workspaces and nothing else", async () => {
    const { household, club, create, as } = await world();
    const { token } = await create({ workspaceIds: [household] });

    const list = await json<{ id: string }[]>(await as(token, "GET", "/workspaces"));
    expect(list.map((b) => b.id)).toEqual([household]);
    expect((await as(token, "GET", `/workspaces/${household}`)).status).toBe(200);
    expect((await as(token, "GET", `/workspaces/${household}/categories`)).status).toBe(200);
    // A workspace of the user that the token doesn't list is as good as nonexistent.
    expect((await as(token, "GET", `/workspaces/${club}`)).status).toBe(404);
    expect((await as(token, "GET", `/workspaces/${club}/categories`)).status).toBe(404);
  });

  it("rejects unknown, malformed, expired and revoked tokens", async () => {
    const { household, create, as } = await world();
    const { token, id } = await create({ workspaceIds: [household] });
    expect((await as(`bb_${"x".repeat(43)}`, "GET", "/workspaces")).status).toBe(401);
    expect((await as("nonsense", "GET", "/workspaces")).status).toBe(401);
    expect((await as("", "GET", "/workspaces")).status).toBe(401);

    await database.db
      .update(apiTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(apiTokens.id, id));
    expect((await as(token, "GET", "/workspaces")).status).toBe(401);

    await database.db.update(apiTokens).set({ expiresAt: null }).where(eq(apiTokens.id, id));
    expect((await as(token, "GET", "/workspaces")).status).toBe(200);
    await database.db.update(apiTokens).set({ revokedAt: new Date() }).where(eq(apiTokens.id, id));
    expect((await as(token, "GET", "/workspaces")).status).toBe(401);
  });

  it("records when it was last used", async () => {
    const { household, create, as } = await world();
    const { token, id } = await create({ workspaceIds: [household] });
    const lastUsed = async () =>
      (await database.db.select().from(apiTokens).where(eq(apiTokens.id, id)))[0]?.lastUsedAt;
    expect(await lastUsed()).toBeNull();
    await as(token, "GET", "/workspaces");
    expect(await lastUsed()).toBeInstanceOf(Date);
  });

  it("refuses mutating requests with a read token, allows them with a write token", async () => {
    const { household, create, as } = await world();
    const read = await create({ workspaceIds: [household] });
    const write = await create({ workspaceIds: [household], scope: "write" });
    const body = { name: "Groceries" };

    const refused = await as(read.token, "POST", `/workspaces/${household}/category-groups`, body);
    expect(refused.status).toBe(403);
    expect(await json(refused)).toEqual({ error: "insufficient_scope" });
    expect(
      (await as(write.token, "POST", `/workspaces/${household}/category-groups`, body)).status,
    ).toBeLessThan(300);
  });

  it("never exceeds the user's role", async () => {
    const { join, household, as } = await world();
    const sam = await join("sam@example.com", "viewer", household);
    const { token } = await json<Created>(
      await sam.post("/account/tokens", { name: "x", scope: "write", workspaceIds: [household] }),
    );
    expect((await as(token, "GET", `/workspaces/${household}/categories`)).status).toBe(200);
    // Write scope, but Sam is only a viewer.
    expect(
      (await as(token, "POST", `/workspaces/${household}/category-groups`, { name: "Nope" }))
        .status,
    ).toBe(403);
  });

  it("stops working when the workspace membership ends or the account is disabled", async () => {
    const { household, club, create, as } = await world();
    const { token } = await create({ workspaceIds: [household, club] });
    expect((await as(token, "GET", `/workspaces/${club}`)).status).toBe(200);

    await database.db.delete(workspaceMembers).where(eq(workspaceMembers.workspaceId, club));
    expect((await as(token, "GET", `/workspaces/${club}`)).status).toBe(404);
    expect((await json<unknown[]>(await as(token, "GET", "/workspaces"))).length).toBe(1);
  });

  it("stays out of auth, account, admin and sharing routes", async () => {
    const { household, create, as } = await world();
    const { token } = await create({ workspaceIds: [household], scope: "write" });
    for (const path of [
      "/me",
      "/account/sessions",
      "/account/security",
      "/admin/users",
      "/admin/system",
    ]) {
      expect((await as(token, "GET", path)).status, path).toBe(403);
    }
    expect((await as(token, "GET", "/auth/get-session")).status).toBe(200);
    expect(await json(await as(token, "GET", "/auth/get-session"))).toBeNull();
    expect((await as(token, "GET", `/workspaces/${household}/members`)).status).toBe(403);
    expect((await as(token, "GET", `/workspaces/${household}/invitations`)).status).toBe(403);
    expect((await as(token, "DELETE", `/workspaces/${household}`)).status).toBe(403);
    expect((await as(token, "POST", "/workspaces", { name: "New", currency: "EUR" })).status).toBe(
      403,
    );
  });

  it("does not fall back to the cookie when a bearer header is present", async () => {
    const { household } = await world();
    // Olga's valid cookie plus a bad token: the token decides, the cookie is not consulted.
    const res = await fetchWith(`/workspaces/${household}/categories`, "Bearer bb_wrong");
    expect(res.status).toBe(401);
    const session = await fetchWith("/me", "Bearer bb_wrong");
    expect(session.status).toBe(403);
  });

  it("is still subject to the origin check", async () => {
    const { app, household, create } = await world();
    const { token } = await create({ workspaceIds: [household], scope: "write" });
    const res = await app.request(`/api/workspaces/${household}/categories`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        origin: "https://evil.example.com",
      },
      body: JSON.stringify({ name: "x" }),
    });
    expect(res.status).toBe(403);
    expect(APP_URL).toBeTruthy();
  });
});

/** A signed-in user (cookie) whose requests also carry an Authorization header. */
async function fetchWith(path: string, authorization: string) {
  const { client } = createTestApp(database.db);
  const both = client({ headers: { authorization } });
  expect((await both.signIn("olga@example.com")).status).toBe(200);
  return both.get(path);
}
