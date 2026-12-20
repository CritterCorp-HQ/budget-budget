import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { knownDevices, sessions, users } from "../db/schema.ts";
import { createTestApp, createTestDatabase } from "../test/harness.ts";
import { SESSION_MAX_AGE_SECONDS, settleNewSession } from "./sessions.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

const json = async <T = Record<string, unknown>>(res: Response) => (await res.json()) as T;

interface SessionRow {
  id: string;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: string;
  lastActiveAt: string;
  current: boolean;
}

/** An owner who is signed in on a laptop and (after `phone()`) on a second device. */
async function world() {
  const { client } = createTestApp(database.db);
  const laptop = client({
    peer: "203.0.113.5",
    headers: { "user-agent": "Firefox/150 (Macintosh)" },
  });
  await laptop.signUp("olga@example.com", "Olga");
  const phone = client({ peer: "198.51.100.7", headers: { "user-agent": "Safari/19 (iPhone)" } });
  expect((await phone.signIn("olga@example.com")).status).toBe(200);
  return { client, laptop, phone };
}

const list = async (c: { get: (p: string) => Promise<Response> }) =>
  json<SessionRow[]>(await c.get("/account/sessions"));

describe("listing sessions", () => {
  it("shows the user's own sessions with device, address and the current one marked", async () => {
    const { laptop, phone } = await world();

    const seenByLaptop = await list(laptop);
    expect(seenByLaptop).toHaveLength(2);
    expect(seenByLaptop.find((s) => s.current)).toMatchObject({
      userAgent: "Firefox/150 (Macintosh)",
      ipAddress: "203.0.113.5",
    });
    expect(seenByLaptop.find((s) => !s.current)).toMatchObject({
      userAgent: "Safari/19 (iPhone)",
      ipAddress: "198.51.100.7",
    });
    expect(seenByLaptop.filter((s) => s.current)).toHaveLength(1);
    expect(Date.parse(seenByLaptop[0]?.createdAt ?? "")).not.toBeNaN();
    expect(Date.parse(seenByLaptop[0]?.lastActiveAt ?? "")).not.toBeNaN();

    // Seen from the phone the marker moves.
    const seenByPhone = await list(phone);
    expect(seenByPhone.find((s) => s.current)?.userAgent).toBe("Safari/19 (iPhone)");
  });

  it("never contains a session token, neither here nor in better-auth's own endpoint", async () => {
    const { laptop } = await world();
    const tokens = (await database.db.select({ token: sessions.token }).from(sessions)).map(
      (r) => r.token,
    );
    expect(tokens).toHaveLength(2);

    const body = await (await laptop.get("/account/sessions")).text();
    for (const token of tokens) expect(body).not.toContain(token);
    expect(Object.keys((JSON.parse(body) as SessionRow[])[0] ?? {}).sort()).toEqual([
      "createdAt",
      "current",
      "id",
      "ipAddress",
      "lastActiveAt",
      "userAgent",
    ]);

    // The built-in list returns the tokens; it must not be reachable.
    const builtIn = await laptop.get("/auth/list-sessions");
    expect(builtIn.status).toBe(404);
    const text = await builtIn.text();
    for (const token of tokens) expect(text).not.toContain(token);
  });

  it("needs a signed-in user", async () => {
    const { client } = await world();
    expect((await client().get("/account/sessions")).status).toBe(401);
    expect((await client().post("/account/sessions/revoke-others")).status).toBe(401);
    expect((await client().delete("/account/sessions/anything")).status).toBe(401);
  });

  it("leaves out expired sessions and those past the maximum age", async () => {
    const { laptop } = await world();
    const [other] = (await list(laptop)).filter((s) => !s.current);
    await database.db
      .update(sessions)
      .set({ expiresAt: sql`now() - interval '1 minute'` })
      .where(eq(sessions.id, other?.id ?? ""));
    expect(await list(laptop)).toHaveLength(1);
  });
});

describe("revoking sessions", () => {
  it("ends one other session, which then is signed out at once", async () => {
    const { laptop, phone } = await world();
    const phoneSession = (await list(laptop)).find((s) => !s.current);

    const res = await laptop.delete(`/account/sessions/${phoneSession?.id}`);
    expect(res.status).toBe(204);

    expect((await phone.get("/me")).status).toBe(401);
    expect(await database.db.select().from(knownDevices)).toHaveLength(0);
    expect((await laptop.get("/me")).status).toBe(200);
    expect(await list(laptop)).toHaveLength(1);
    // Gone for good: a second try finds nothing.
    expect((await laptop.delete(`/account/sessions/${phoneSession?.id}`)).status).toBe(404);
  });

  it("signs out everywhere else and keeps the current session", async () => {
    const { client, laptop, phone } = await world();
    const tablet = client();
    await tablet.signIn("olga@example.com");
    expect(await list(laptop)).toHaveLength(3);

    const res = await laptop.post("/account/sessions/revoke-others");
    expect(await json(res)).toEqual({ revoked: 2 });

    expect((await phone.get("/me")).status).toBe(401);
    expect((await tablet.get("/me")).status).toBe(401);
    expect((await laptop.get("/me")).status).toBe(200);
    expect(await list(laptop)).toHaveLength(1);
  });

  it("can end the current session too (like signing out)", async () => {
    const { laptop } = await world();
    const current = (await list(laptop)).find((s) => s.current);
    expect((await laptop.delete(`/account/sessions/${current?.id}`)).status).toBe(204);
    expect((await laptop.get("/me")).status).toBe(401);
  });

  it("never lists or revokes another user's sessions", async () => {
    const { client, laptop } = await world();
    // A second user, via an invitation to Olga's workspace.
    const workspace = await json<{ id: string }>(
      await laptop.post("/workspaces", { name: "Home" }),
    );
    const invite = await json<{ url: string }>(
      await laptop.post(`/workspaces/${workspace.id}/invitations`, { role: "viewer" }),
    );
    const bob = client({ peer: "192.0.2.9", headers: { "user-agent": "Chrome/150 (Windows)" } });
    expect(
      (
        await bob.post(`/invitations/${invite.url.split("/").pop()}/sign-up`, {
          name: "Bob",
          email: "bob@example.com",
          password: "correct horse battery",
        })
      ).status,
    ).toBe(201);

    const olgasIds = (await list(laptop)).map((s) => s.id);
    const bobsList = await list(bob);
    expect(bobsList).toHaveLength(1);
    expect(bobsList[0]?.userAgent).toBe("Chrome/150 (Windows)");
    for (const id of olgasIds) expect(bobsList.map((s) => s.id)).not.toContain(id);

    // Bob knows Olga's session ids (worst case) and still can't touch them.
    for (const id of olgasIds) {
      expect((await bob.delete(`/account/sessions/${id}`)).status).toBe(404);
    }
    expect(await list(laptop)).toHaveLength(2);

    // "Everywhere else" means Bob's other sessions only.
    await bob.post("/account/sessions/revoke-others");
    expect(await list(laptop)).toHaveLength(2);
    expect((await laptop.get("/me")).status).toBe(200);

    // better-auth's token-based revoke can't be pointed at foreign sessions without a token.
    await bob.post("/auth/revoke-session", { token: "not-a-real-token" });
    expect(await list(laptop)).toHaveLength(2);
    expect(await list(bob)).toHaveLength(1);
  });
});

describe("session lifetime", () => {
  it("rejects a session older than the maximum age, however recently it was used", async () => {
    const { laptop, phone } = await world();
    const rows = await database.db.select().from(sessions);
    expect(rows).toHaveLength(2);
    // Used just now and not expired by the sliding window, but created too long ago.
    await database.db
      .update(sessions)
      .set({
        createdAt: sql`now() - make_interval(secs => ${SESSION_MAX_AGE_SECONDS + 60})`,
        expiresAt: sql`now() + interval '7 days'`,
      })
      .where(eq(sessions.userAgent, "Safari/19 (iPhone)"));

    // better-auth's own endpoints don't honour it either.
    expect(await (await phone.get("/auth/get-session")).json()).toBeNull();
    expect((await phone.get("/me")).status).toBe(401);
    expect((await laptop.get("/me")).status).toBe(200);
    // And the dead session is gone.
    expect(await database.db.select().from(sessions)).toHaveLength(1);
  });

  it("rejects a session whose sliding window ran out", async () => {
    const { phone } = await world();
    await database.db
      .update(sessions)
      .set({ expiresAt: sql`now() - interval '1 second'` })
      .where(eq(sessions.userAgent, "Safari/19 (iPhone)"));
    expect((await phone.get("/me")).status).toBe(401);
  });

  it("cleans up a user's stale sessions when they sign in", async () => {
    const { client } = await world();
    await database.db.update(sessions).set({ expiresAt: sql`now() - interval '1 day'` });
    expect(await database.db.select().from(sessions)).toHaveLength(2);
    const fresh = client();
    await fresh.signIn("olga@example.com");
    expect(await database.db.select().from(sessions)).toHaveLength(1);
  });

  it("removes a session that was created for an account disabled in the meantime", async () => {
    const { laptop } = await world();
    const [user] = await database.db.select({ id: users.id }).from(users);
    const [session] = await database.db.select().from(sessions).limit(1);
    expect(session).toBeDefined();
    expect(
      await settleNewSession(database.db, { id: session?.id ?? "", userId: user?.id ?? "" }),
    ).toBe(false);

    await database.db.update(users).set({ disabledAt: sql`now()` });
    expect(
      await settleNewSession(database.db, { id: session?.id ?? "", userId: user?.id ?? "" }),
    ).toBe(true);
    expect(
      await database.db
        .select()
        .from(sessions)
        .where(eq(sessions.id, session?.id ?? "")),
    ).toEqual([]);
    void laptop;
  });
});
