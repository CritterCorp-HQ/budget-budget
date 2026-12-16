import { count, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  authAccounts,
  invitations,
  sessions,
  users,
  workspaceMembers,
  workspaces,
} from "../db/schema.ts";
import { createTestApp, createTestDatabase, type TestClient } from "../test/harness.ts";
import { secretOf, totp } from "../test/totp.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

const PASSWORD = "correct horse battery";
const json = async <T = Record<string, unknown>>(res: Response) => (await res.json()) as T;

interface AdminUser {
  id: string;
  name: string;
  email: string;
  instanceRole: "owner" | "member";
  twoFactorEnabled: boolean;
  createdAt: string;
  disabledAt: string | null;
  lastActiveAt: string | null;
  workspaces: { name: string; role: string; members: number; owners: number }[];
}

/** The instance owner "Olga" with a workspace "Home", and people who join it through invitations. */
async function world() {
  const { client } = createTestApp(database.db);
  const owner = client();
  await owner.signUp("olga@example.com", "Olga");
  const home = await json<{ id: string }>(await owner.post("/workspaces", { name: "Home" }));

  async function join(role: "owner" | "editor" | "viewer", email: string) {
    const invite = await json<{ url: string }>(
      await owner.post(`/workspaces/${home.id}/invitations`, { role }),
    );
    const person = client();
    const res = await person.post(`/invitations/${invite.url.split("/").pop()}/sign-up`, {
      name: email.split("@")[0],
      email,
      password: PASSWORD,
    });
    expect(res.status).toBe(201);
    return person;
  }
  const idOf = async (c: TestClient) =>
    (await json<{ user: { id: string } }>(await c.get("/me"))).user.id;
  const users_ = async () => json<AdminUser[]>(await owner.get("/admin/users"));
  const byEmail = async (email: string) => (await users_()).find((u) => u.email === email);

  return { client, owner, home: home.id, join, idOf, users: users_, byEmail };
}

describe("authorization of the admin endpoints", () => {
  it("answers 401 without a session and 403 to every non-owner", async () => {
    const { client, join, idOf, home } = await world();
    const bob = await join("owner", "bob@example.com"); // owner of a workspace is not instance owner
    const viewer = await join("viewer", "vera@example.com");
    const target = await idOf(viewer);

    const calls: [string, string][] = [
      ["GET", "/admin/users"],
      ["POST", `/admin/users/${target}/disable`],
      ["POST", `/admin/users/${target}/enable`],
      ["DELETE", `/admin/users/${target}`],
      ["DELETE", `/admin/users/${target}?deleteOwnWorkspaces=true`],
    ];
    for (const [method, path] of calls) {
      expect((await client().request(method, path, {})).status, `anonymous ${method} ${path}`).toBe(
        401,
      );
      for (const who of [bob, viewer]) {
        expect((await who.request(method, path, {})).status, `member ${method} ${path}`).toBe(403);
      }
    }
    // Nothing happened.
    const rows = await database.db.select().from(users);
    expect(rows.filter((u) => u.disabledAt)).toHaveLength(0);
    expect(rows).toHaveLength(3);
    expect(home).toBeTruthy();
    expect((await viewer.get("/me")).status).toBe(200);
  });

  it("does not let a member disable the instance owner or themselves", async () => {
    const { join, idOf, owner } = await world();
    const bob = await join("editor", "bob@example.com");
    expect((await bob.post(`/admin/users/${await idOf(owner)}/disable`, {})).status).toBe(403);
    expect((await bob.post(`/admin/users/${await idOf(bob)}/disable`, {})).status).toBe(403);
    expect((await owner.get("/me")).status).toBe(200);
  });
});

describe("listing users", () => {
  it("shows name, email, 2FA, creation, state and workspaces, but no secrets", async () => {
    const { owner, join, users: all } = await world();
    await join("editor", "bob@example.com");
    const res = await owner.get("/admin/users");
    const text = await res.text();
    const list = JSON.parse(text) as AdminUser[];

    expect(list.map((u) => u.email)).toEqual(["olga@example.com", "bob@example.com"]);
    expect(list[0]).toMatchObject({
      name: "Olga",
      instanceRole: "owner",
      twoFactorEnabled: false,
      disabledAt: null,
      workspaces: [{ name: "Home", role: "owner", members: 2, owners: 1 }],
    });
    expect(list[1]).toMatchObject({
      name: "bob",
      instanceRole: "member",
      workspaces: [{ name: "Home", role: "editor", members: 2, owners: 1 }],
    });
    expect(Date.parse(list[0]?.createdAt ?? "")).not.toBeNaN();
    expect(Date.parse(list[1]?.lastActiveAt ?? "")).not.toBeNaN();
    for (const forbidden of ["password", "token", "secret", "scrypt"]) {
      expect(text.toLowerCase()).not.toContain(forbidden);
    }
    void all;
  });
});

describe("disabling a user", () => {
  it("ends their sessions at once: the very next request fails", async () => {
    const { owner, join, idOf } = await world();
    const bob = await join("editor", "bob@example.com");
    const bobId = await idOf(bob);
    expect((await bob.get("/me")).status).toBe(200);
    expect((await bob.get("/workspaces")).status).toBe(200);

    const res = await owner.post(`/admin/users/${bobId}/disable`, {});
    expect(res.status).toBe(204);

    expect((await bob.get("/me")).status).toBe(401);
    expect((await bob.get("/workspaces")).status).toBe(401);
    expect((await bob.get("/account/sessions")).status).toBe(401);
    expect((await bob.get("/auth/get-session")).status).toBe(200);
    expect(await (await bob.get("/auth/get-session")).json()).toBeNull();
    expect(await database.db.select().from(sessions).where(eq(sessions.userId, bobId))).toEqual([]);
    // Olga is untouched.
    expect((await owner.get("/me")).status).toBe(200);
  });

  it("rejects a session that exists in the database although the account is disabled", async () => {
    const { owner, join, idOf } = await world();
    const bob = await join("editor", "bob@example.com");
    const bobId = await idOf(bob);
    // Simulates a sign-in that raced with the disable: the session row is there anyway.
    await database.db.update(users).set({ disabledAt: new Date() }).where(eq(users.id, bobId));
    expect(
      await database.db.select().from(sessions).where(eq(sessions.userId, bobId)),
    ).toHaveLength(1);

    expect((await bob.get("/me")).status).toBe(401);
    expect((await bob.get("/workspaces")).status).toBe(401);
    expect((await bob.post("/workspaces", { name: "Sneaky" })).status).toBe(401);
    expect(
      (
        await bob.post("/auth/change-password", {
          currentPassword: PASSWORD,
          newPassword: "another long password",
        })
      ).status,
    ).toBe(401);
    void owner;
  });

  it("refuses every way to sign in, with the right password", async () => {
    const { client, owner, join, idOf } = await world();
    const bob = await join("editor", "bob@example.com");
    await owner.post(`/admin/users/${await idOf(bob)}/disable`, {});

    const browser = client();
    const res = await browser.signIn("bob@example.com");
    expect(res.status).toBe(403);
    expect(await json(res)).toMatchObject({ code: "ACCOUNT_DISABLED" });
    expect((await browser.get("/me")).status).toBe(401);
    // Only Olga's session exists.
    expect((await database.db.select({ n: count() }).from(sessions))[0]?.n).toBe(1);

    // A wrong password looks the same as for any account, so the state isn't revealed.
    const wrong = await client().post("/auth/sign-in/email", {
      email: "bob@example.com",
      password: "wrong wrong wrong",
    });
    expect(wrong.status).toBe(401);
    expect(await json(wrong)).toMatchObject({ code: "INVALID_EMAIL_OR_PASSWORD" });
  });

  it("stops the second-factor step of a sign-in that was under way", async () => {
    const { client, owner, join, idOf } = await world();
    const bob = await join("editor", "bob@example.com");
    const bobId = await idOf(bob);
    const enabled = await json<{ totpURI: string }>(
      await bob.post("/auth/two-factor/enable", { password: PASSWORD }),
    );
    const secret = secretOf(enabled.totpURI);
    expect((await bob.post("/auth/two-factor/verify-totp", { code: totp(secret) })).status).toBe(
      200,
    );

    // Password step done on a new device: a challenge cookie, no session yet.
    const device = client();
    expect(await json(await device.signIn("bob@example.com"))).toMatchObject({
      twoFactorRedirect: true,
    });
    expect((await owner.post(`/admin/users/${bobId}/disable`, {})).status).toBe(204);

    // Disabling voided the challenge ...
    expect((await device.post("/auth/two-factor/verify-totp", { code: totp(secret) })).status).toBe(
      401,
    );
    expect((await device.get("/me")).status).toBe(401);

    // ... and even a challenge that survived (here: flagged directly in the database) can't be
    // turned into a session.
    await database.db.update(users).set({ disabledAt: null }).where(eq(users.id, bobId));
    const second = client();
    await second.signIn("bob@example.com");
    await database.db.update(users).set({ disabledAt: new Date() }).where(eq(users.id, bobId));
    const verify = await second.post("/auth/two-factor/verify-totp", { code: totp(secret) });
    expect(verify.status).toBe(403);
    expect(await json(verify)).toMatchObject({ code: "ACCOUNT_DISABLED" });
    expect((await second.get("/me")).status).toBe(401);
    expect((await second.get("/account/security")).status).toBe(401);
    // Only Olga's session exists.
    expect((await database.db.select({ n: count() }).from(sessions))[0]?.n).toBe(1);
  });

  it("revokes the open invitations of a disabled user", async () => {
    const { client, owner, join, idOf, home } = await world();
    const bob = await join("owner", "bob@example.com");
    const bobId = await idOf(bob);
    // Bob has a pending invitation for a new person.
    const invite = await json<{ url: string }>(
      await bob.post(`/workspaces/${home}/invitations`, { role: "editor" }),
    );
    const token = invite.url.split("/").pop();
    expect((await client().get(`/invitations/${token}`)).status).toBe(200);

    await owner.post(`/admin/users/${bobId}/disable`, {});

    // The link of a disabled user stops working: nobody can still come in through it.
    expect((await client().get(`/invitations/${token}`)).status).toBe(404);
    const intruder = client();
    const res = await intruder.post(`/invitations/${token}/sign-up`, {
      name: "Eve",
      email: "eve@example.com",
      password: PASSWORD,
    });
    expect(res.status).toBe(404);
    expect(
      await database.db.select().from(invitations).where(eq(invitations.createdBy, bobId)),
    ).toHaveLength(0);
    expect((await database.db.select({ n: count() }).from(users))[0]?.n).toBe(2);
  });

  it("can't use the old session to accept an invitation either", async () => {
    const { client, owner, join, idOf } = await world();
    const bob = await join("viewer", "bob@example.com");
    const other = await json<{ id: string }>(await owner.post("/workspaces", { name: "Other" }));
    const invite = await json<{ url: string }>(
      await owner.post(`/workspaces/${other.id}/invitations`, { role: "viewer" }),
    );
    await owner.post(`/admin/users/${await idOf(bob)}/disable`, {});
    const res = await bob.post(`/invitations/${invite.url.split("/").pop()}/accept`, {});
    expect(res.status).toBe(401);
    void client;
  });

  it("can be undone: enabling lets them sign in again, old sessions stay dead", async () => {
    const { client, owner, join, idOf, byEmail } = await world();
    const bob = await join("editor", "bob@example.com");
    const bobId = await idOf(bob);

    await owner.post(`/admin/users/${bobId}/disable`, {});
    expect((await byEmail("bob@example.com"))?.disabledAt).not.toBeNull();
    // Disabling twice is harmless.
    expect((await owner.post(`/admin/users/${bobId}/disable`, {})).status).toBe(204);

    expect((await owner.post(`/admin/users/${bobId}/enable`, {})).status).toBe(204);
    expect((await byEmail("bob@example.com"))?.disabledAt).toBeNull();
    expect((await bob.get("/me")).status).toBe(401);

    const again = client();
    expect((await again.signIn("bob@example.com")).status).toBe(200);
    // Memberships survived.
    expect(await json<unknown[]>(await again.get("/workspaces"))).toHaveLength(1);
  });

  it("revokes trusted devices and pending challenges (see two-factor tests)", async () => {
    const { owner, join, idOf } = await world();
    const bob = await join("editor", "bob@example.com");
    const bobId = await idOf(bob);
    await database.client.query(
      `insert into verifications (id, identifier, value, expires_at)
       values ('v1', 'trust-device-abc', $1, now() + interval '1 day'),
              ('v2', '2fa-abc', $1, now() + interval '1 day'),
              ('v3', 'something-else', $1, now() + interval '1 day')`,
      [bobId],
    );
    await owner.post(`/admin/users/${bobId}/disable`, {});
    const left = await database.client.query<{ identifier: string }>(
      "select identifier from verifications",
    );
    expect(left.rows.map((r) => r.identifier)).toEqual(["something-else"]);
  });

  it("404s for an unknown user", async () => {
    const { owner } = await world();
    expect((await owner.post("/admin/users/nobody/disable", {})).status).toBe(404);
    expect((await owner.post("/admin/users/nobody/enable", {})).status).toBe(404);
    expect((await owner.delete("/admin/users/nobody")).status).toBe(404);
  });
});

describe("the instance owner", () => {
  it("can't disable or delete themselves, and stays the only owner", async () => {
    const { owner, idOf } = await world();
    const me = await idOf(owner);

    const disable = await owner.post(`/admin/users/${me}/disable`, {});
    expect(disable.status).toBe(409);
    expect(await json(disable)).toEqual({ error: "instance_owner" });
    const del = await owner.delete(`/admin/users/${me}?deleteOwnWorkspaces=true`);
    expect(del.status).toBe(409);
    expect(await json(del)).toEqual({ error: "instance_owner" });

    expect((await owner.get("/me")).status).toBe(200);
    const [row] = await database.db.select().from(users).where(eq(users.id, me));
    expect(row).toMatchObject({ instanceRole: "owner", disabledAt: null });
    expect((await database.db.select().from(workspaces)).length).toBe(1);
  });

  it("survives simultaneous attempts", async () => {
    const { owner, idOf } = await world();
    const me = await idOf(owner);
    const results = await Promise.all([
      owner.post(`/admin/users/${me}/disable`, {}),
      owner.delete(`/admin/users/${me}?deleteOwnWorkspaces=true`),
      owner.post(`/admin/users/${me}/disable`, {}),
      owner.delete(`/admin/users/${me}`),
    ]);
    expect(results.map((r) => r.status)).toEqual([409, 409, 409, 409]);
    const owners = await database.db.select().from(users).where(eq(users.instanceRole, "owner"));
    expect(owners).toHaveLength(1);
    expect(owners[0]?.disabledAt).toBeNull();
    expect((await owner.get("/me")).status).toBe(200);
  });

  it("can't be disabled or deleted by the service functions either", async () => {
    const { idOf, owner } = await world();
    const { disableUser, deleteUser } = await import("./user-admin.ts");
    const me = await idOf(owner);
    expect(await disableUser(database.db, me)).toBe("instance_owner");
    expect(await deleteUser(database.db, me, { deleteOwnWorkspaces: true })).toEqual({
      status: "instance_owner",
    });
  });
});

describe("deleting a user", () => {
  it("removes the account, its sessions and its login, and keeps workspaces of others", async () => {
    const { owner, join, idOf, home } = await world();
    const bob = await join("editor", "bob@example.com");
    const bobId = await idOf(bob);

    const res = await owner.delete(`/admin/users/${bobId}`);
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ deletedWorkspaces: 0 });

    expect((await bob.get("/me")).status).toBe(401);
    expect(await database.db.select().from(users).where(eq(users.id, bobId))).toEqual([]);
    expect(
      await database.db.select().from(authAccounts).where(eq(authAccounts.userId, bobId)),
    ).toEqual([]);
    expect(
      await database.db.select().from(workspaceMembers).where(eq(workspaceMembers.userId, bobId)),
    ).toEqual([]);
    // The workspace is still there, with its owner.
    expect(await database.db.select().from(workspaces).where(eq(workspaces.id, home))).toHaveLength(
      1,
    );
    expect((await owner.get(`/workspaces/${home}`)).status).toBe(200);
    const stillThere = await database.db.select().from(users);
    expect(stillThere.map((u) => u.email)).toEqual(["olga@example.com"]);
  });

  it("works for a disabled user as well", async () => {
    const { owner, join, idOf } = await world();
    const bob = await join("editor", "bob@example.com");
    const bobId = await idOf(bob);
    await owner.post(`/admin/users/${bobId}/disable`, {});
    expect((await owner.delete(`/admin/users/${bobId}`)).status).toBe(200);
  });

  it("is refused while the user is the last owner of a workspace that has other members", async () => {
    const { client, owner, join, idOf } = await world();
    const bob = await join("editor", "bob@example.com");
    const bobId = await idOf(bob);
    const shared = await json<{ id: string }>(await bob.post("/workspaces", { name: "Shared" }));
    const invite = await json<{ url: string }>(
      await bob.post(`/workspaces/${shared.id}/invitations`, { role: "editor" }),
    );
    await owner.post(`/invitations/${invite.url.split("/").pop()}/accept`, {});

    for (const query of ["", "?deleteOwnWorkspaces=true"]) {
      const res = await owner.delete(`/admin/users/${bobId}${query}`);
      expect(res.status).toBe(409);
      expect(await json(res)).toEqual({
        error: "owns_shared_workspaces",
        workspaces: [{ id: shared.id, name: "Shared", members: 2 }],
      });
    }
    // Nothing was touched: account, membership and the workspace are all there, and Olga (who
    // is a member, not an owner) didn't get any more rights.
    expect(await database.db.select().from(users).where(eq(users.id, bobId))).toHaveLength(1);
    expect(
      await database.db.select().from(workspaces).where(eq(workspaces.id, shared.id)),
    ).toHaveLength(1);
    expect((await owner.patch(`/workspaces/${shared.id}`, { name: "Mine now" })).status).toBe(403);

    // The way out: Bob hands over ownership; afterwards the deletion goes through.
    const olgaId = await idOf(owner);
    expect(
      (await bob.patch(`/workspaces/${shared.id}/members/${olgaId}`, { role: "owner" })).status,
    ).toBe(200);
    const done = await owner.delete(`/admin/users/${bobId}`);
    expect(done.status).toBe(200);
    expect(await json(done)).toEqual({ deletedWorkspaces: 0 });
    expect((await owner.get(`/workspaces/${shared.id}`)).status).toBe(200);
    expect(
      await database.db
        .select()
        .from(workspaceMembers)
        .where(eq(workspaceMembers.workspaceId, shared.id)),
    ).toHaveLength(1);
    void client;
  });

  it("deletes workspaces only this user belongs to, but only when told so", async () => {
    const { owner, join, idOf } = await world();
    const bob = await join("editor", "bob@example.com");
    const bobId = await idOf(bob);
    const mine = await json<{ id: string }>(await bob.post("/workspaces", { name: "Bobs own" }));

    const blocked = await owner.delete(`/admin/users/${bobId}`);
    expect(blocked.status).toBe(409);
    expect(await json(blocked)).toEqual({
      error: "owns_workspaces",
      workspaces: [{ id: mine.id, name: "Bobs own", members: 1 }],
    });
    expect(
      await database.db.select().from(workspaces).where(eq(workspaces.id, mine.id)),
    ).toHaveLength(1);
    expect(await database.db.select().from(users).where(eq(users.id, bobId))).toHaveLength(1);

    const res = await owner.delete(`/admin/users/${bobId}?deleteOwnWorkspaces=true`);
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ deletedWorkspaces: 1 });
    expect(await database.db.select().from(workspaces).where(eq(workspaces.id, mine.id))).toEqual(
      [],
    );
    // Home (shared with Olga, Bob only editor) is untouched.
    expect(await database.db.select().from(workspaces)).toHaveLength(1);
  });

  it("is fine when another owner remains", async () => {
    const { owner, join, idOf, home } = await world();
    const bob = await join("owner", "bob@example.com");
    expect((await owner.delete(`/admin/users/${await idOf(bob)}`)).status).toBe(200);
    expect((await owner.get(`/workspaces/${home}`)).status).toBe(200);
  });

  it("removes their pending invitations and a lockout counter for their email", async () => {
    const { owner, join, idOf, home } = await world();
    const bob = await join("owner", "bob@example.com");
    await bob.post(`/workspaces/${home}/invitations`, { role: "viewer" });
    expect(
      await database.client.query("select 1 from invitations where created_by = $1", [
        await idOf(bob),
      ]),
    ).toMatchObject({ rows: [{}] });
    await database.client.query(
      "insert into sign_in_attempts (email, failures) values ('bob@example.com', 3)",
    );
    expect((await owner.delete(`/admin/users/${await idOf(bob)}`)).status).toBe(200);
    expect(await database.db.select().from(invitations)).toHaveLength(1); // Olga's, accepted
    const rows = await database.client.query("select * from sign_in_attempts");
    expect(rows.rows).toHaveLength(0);
  });

  it("lets the email sign up again only through a new invitation", async () => {
    const { client, owner, join, idOf, home } = await world();
    const bob = await join("editor", "bob@example.com");
    await owner.delete(`/admin/users/${await idOf(bob)}`);
    expect((await client().signIn("bob@example.com")).status).toBe(401);
    expect((await client().signUp("bob@example.com")).status).toBe(403);
    void home;
  });
});
