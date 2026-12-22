import { createHash } from "node:crypto";
import { count, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { knownDevices, users } from "../db/schema.ts";
import { createTestApp, createTestDatabase, TEST_SETUP_TOKEN } from "../test/harness.ts";
import { clearSignInAttempts } from "./sign-in-lockout.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

const json = async <T = Record<string, unknown>>(res: Response) => (await res.json()) as T;

function setup() {
  return createTestApp(database.db).client;
}

describe("first user", () => {
  it("requires the setup token before creating any account", async () => {
    const client = setup();
    for (const setupToken of [undefined, "wrong"]) {
      const res = await client().post("/auth/sign-up/email", {
        setupToken,
        name: "Guest",
        email: "guest@example.com",
        password: "correct horse battery",
      });
      expect(res.status).toBe(403);
      expect(await json(res)).toMatchObject({ code: "INVALID_SETUP_TOKEN" });
    }
    expect(await database.db.select().from(users)).toHaveLength(0);
  });

  it("is told that setup is needed until an account exists", async () => {
    const client = setup();
    expect(await json(await client().get("/setup"))).toEqual({ needed: true });
    await client().signUp("owner@example.com");
    expect(await json(await client().get("/setup"))).toEqual({ needed: false });
  });

  it("becomes the instance owner and is signed in", async () => {
    const owner = setup()();
    expect((await owner.signUp("owner@example.com", "Olga")).status).toBe(200);

    const me = await json<{ user: { name: string; email: string; instanceRole: string } }>(
      await owner.get("/me"),
    );
    expect(me.user).toMatchObject({
      name: "Olga",
      email: "owner@example.com",
      instanceRole: "owner",
    });
  });

  it("can't claim the owner role through the sign-up request", async () => {
    const client = setup();
    await client().signUp("owner@example.com");
    const res = await client().post("/auth/sign-up/email", {
      email: "x@example.com",
      name: "X",
      password: "correct horse battery",
      instanceRole: "owner",
    });
    expect(res.status).toBe(403);
  });

  it("only one of two simultaneous first sign-ups wins", async () => {
    const client = setup();
    const results = await Promise.all([
      client().signUp("a@example.com"),
      client().signUp("b@example.com"),
    ]);

    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    const owners = await database.db.select().from(users).where(eq(users.instanceRole, "owner"));
    expect(owners).toHaveLength(1);
    const [{ n } = { n: 0 }] = await database.db.select({ n: count() }).from(users);
    expect(n).toBe(1);
  });
});

describe("sign-up after the first user", () => {
  it("is closed", async () => {
    const client = setup();
    await client().signUp("owner@example.com");

    const res = await client().signUp("intruder@example.com");

    expect(res.status).toBe(403);
    expect(await json(res)).toMatchObject({ code: "SIGNUP_CLOSED" });
    const [{ n } = { n: 0 }] = await database.db.select({ n: count() }).from(users);
    expect(n).toBe(1);
  });

  it("rolls back the new account when the invitation update loses the race", async () => {
    const client = setup();
    const owner = client();
    await owner.signUp("owner@example.com");
    const workspace = await json<{ id: string }>(await owner.post("/workspaces", { name: "Home" }));
    const invite = await json<{ url: string }>(
      await owner.post(`/workspaces/${workspace.id}/invitations`, { role: "viewer" }),
    );
    const token = invite.url.split("/").pop();
    // PGlite serializes transactions. Simulate the zero-row UPDATE a losing
    // PostgreSQL transaction sees after waiting for the winner's row lock.
    await database.client.exec(`
      CREATE FUNCTION skip_claim() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RETURN NULL; END $$;
      CREATE TRIGGER skip_claim BEFORE UPDATE ON invitations
        FOR EACH ROW EXECUTE FUNCTION skip_claim();
    `);
    try {
      const result = await client().post(`/invitations/${token}/sign-up`, {
        name: "Guest",
        email: "guest@example.com",
        password: "correct horse battery",
      });
      expect(result.status).toBe(409);
      expect(await database.db.select().from(users)).toHaveLength(1);
    } finally {
      await database.client.exec(
        "DROP TRIGGER skip_claim ON invitations; DROP FUNCTION skip_claim();",
      );
    }
  });

  it("creates only one account for simultaneous sign-ups with one invitation", async () => {
    const client = setup();
    const owner = client();
    await owner.signUp("owner@example.com");
    const workspace = await json<{ id: string }>(await owner.post("/workspaces", { name: "Home" }));
    const invite = await json<{ url: string }>(
      await owner.post(`/workspaces/${workspace.id}/invitations`, { role: "viewer" }),
    );
    const token = invite.url.split("/").pop();
    const results = await Promise.all(
      ["a", "b"].map((name) =>
        client().post(`/invitations/${token}/sign-up`, {
          name,
          email: `${name}@example.com`,
          password: "correct horse battery",
        }),
      ),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await database.db.select().from(users)).toHaveLength(2);
  });

  it("is open with an invitation, once", async () => {
    const client = setup();
    const owner = client();
    await owner.signUp("owner@example.com");
    const workspace = await json<{ id: string }>(await owner.post("/workspaces", { name: "Home" }));
    const invite = await json<{ url: string }>(
      await owner.post(`/workspaces/${workspace.id}/invitations`, { role: "viewer" }),
    );
    const token = invite.url.split("/").pop();

    // The link tells what it is for, without logging in.
    const info = await json(await client().get(`/invitations/${token}`));
    expect(info).toMatchObject({ workspaceName: "Home", role: "viewer" });

    const guest = client();
    const res = await guest.post(`/invitations/${token}/sign-up`, {
      name: "Gerd",
      email: "gerd@example.com",
      password: "correct horse battery",
    });
    expect(res.status).toBe(201);
    const me = await json<{
      user: { instanceRole: string };
      workspaces: { id: string; role: string }[];
    }>(await guest.get("/me"));
    expect(me.user.instanceRole).toBe("member");
    expect(me.workspaces).toMatchObject([{ id: workspace.id, role: "viewer" }]);

    // The token is used up.
    expect((await client().get(`/invitations/${token}`)).status).toBe(404);
    const again = await client().post(`/invitations/${token}/sign-up`, {
      name: "Eve",
      email: "eve@example.com",
      password: "correct horse battery",
    });
    expect(again.status).toBe(404);
  });

  it("rejects unknown, expired and wrongly addressed invitations", async () => {
    const client = setup();
    const owner = client();
    await owner.signUp("owner@example.com");
    const workspace = await json<{ id: string }>(await owner.post("/workspaces", { name: "Home" }));
    const body = { name: "G", email: "gerd@example.com", password: "correct horse battery" };

    expect((await client().post("/invitations/nope/sign-up", body)).status).toBe(404);

    const forOther = await json<{ url: string }>(
      await owner.post(`/workspaces/${workspace.id}/invitations`, { email: "someone@example.com" }),
    );
    const otherToken = forOther.url.split("/").pop();
    expect((await client().post(`/invitations/${otherToken}/sign-up`, body)).status).toBe(403);

    const expired = await json<{ url: string; id: string }>(
      await owner.post(`/workspaces/${workspace.id}/invitations`, {}),
    );
    await database.client.exec("update invitations set expires_at = now() - interval '1 second'");
    const expiredToken = expired.url.split("/").pop();
    expect((await client().get(`/invitations/${expiredToken}`)).status).toBe(404);
    expect((await client().post(`/invitations/${expiredToken}/sign-up`, body)).status).toBe(404);
    const [{ n } = { n: 0 }] = await database.db.select({ n: count() }).from(users);
    expect(n).toBe(1);
  });

  it("lets an existing user join a workspace with a link", async () => {
    const client = setup();
    const owner = client();
    await owner.signUp("owner@example.com");
    const guest = await (async () => {
      const other = client();
      const b = await json<{ id: string }>(await owner.post("/workspaces", { name: "Seed" }));
      const inv = await json<{ url: string }>(
        await owner.post(`/workspaces/${b.id}/invitations`, {}),
      );
      await other.post(`/invitations/${inv.url.split("/").pop()}/sign-up`, {
        name: "Gerd",
        email: "gerd@example.com",
        password: "correct horse battery",
      });
      return other;
    })();
    const second = await json<{ id: string }>(await owner.post("/workspaces", { name: "Trip" }));
    const invite = await json<{ url: string }>(
      await owner.post(`/workspaces/${second.id}/invitations`, { role: "editor" }),
    );
    const token = invite.url.split("/").pop();

    expect((await client().post(`/invitations/${token}/accept`)).status).toBe(401);
    const res = await guest.post(`/invitations/${token}/accept`);

    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ workspaceId: second.id });
    expect((await guest.post(`/invitations/${token}/accept`)).status).toBe(404);
    const mine = await json<{ id: string; role: string }[]>(await guest.get("/workspaces"));
    expect(mine.find((b) => b.id === second.id)?.role).toBe("editor");
  });
});

describe("profile fields on better-auth's own endpoints", () => {
  const names = async () =>
    (await database.db.select({ name: users.name }).from(users)).map((u) => u.name);

  it("normalizes the name on the first sign-up and refuses bad names and an image", async () => {
    const client = setup();
    for (const body of [
      { name: "x".repeat(101) },
      { name: "Olga\u202E" },
      { name: "  " },
      { name: "Olga", image: "javascript:alert(1)" },
    ]) {
      const res = await client().post("/auth/sign-up/email", {
        setupToken: TEST_SETUP_TOKEN,
        email: "owner@example.com",
        password: "correct horse battery",
        ...body,
      });
      expect(res.status).toBe(400);
    }
    expect(await names()).toEqual([]);
    await client().signUp("owner@example.com", "  Olga \n Owner ");
    expect(await names()).toEqual(["Olga Owner"]);
  });

  it("checks the name of an invited sign-up the same way", async () => {
    const client = setup();
    const owner = client();
    await owner.signUp("owner@example.com");
    const workspace = await json<{ id: string }>(await owner.post("/workspaces", { name: "Home" }));
    const invite = await json<{ url: string }>(
      await owner.post(`/workspaces/${workspace.id}/invitations`, { role: "viewer" }),
    );
    const token = invite.url.split("/").pop();
    const res = await client().post(`/invitations/${token}/sign-up`, {
      name: "Gerd\u0007",
      email: "gerd@example.com",
      password: "correct horse battery",
    });
    expect(res.status).toBe(400);
    expect(await json(res)).toMatchObject({ error: "INVALID_NAME" });
    expect((await client().get(`/invitations/${token}`)).status).toBe(200);
  });

  it("limits /update-user to a valid name", async () => {
    const client = setup();
    const owner = client();
    await owner.signUp("owner@example.com", "Olga");
    for (const body of [{ name: "x".repeat(101) }, { image: "https://evil.example/x.png" }]) {
      expect((await owner.post("/auth/update-user", body)).status).toBe(400);
    }
    expect(await names()).toEqual(["Olga"]);
    expect((await owner.post("/auth/update-user", { name: " Olga  O. " })).status).toBe(200);
    expect(await names()).toEqual(["Olga O."]);
  });
});

describe("sessions", () => {
  it("require a valid login on every API route except health and auth", async () => {
    const client = setup();
    const anonymous = client();
    for (const [method, path] of [
      ["GET", "/me"],
      ["GET", "/workspaces"],
      ["POST", "/workspaces"],
      ["GET", "/workspaces/00000000-0000-4000-8000-000000000000"],
      ["GET", "/admin/system"],
    ] as const) {
      expect((await anonymous.request(method, path, {})).status, `${method} ${path}`).toBe(401);
    }
    expect((await anonymous.get("/health")).status).toBe(200);
  });

  it("end with sign-out, and sign-in works with the password", async () => {
    const client = setup();
    const user = client();
    await user.signUp("owner@example.com");
    expect((await user.get("/me")).status).toBe(200);

    expect((await user.post("/auth/sign-out")).status).toBe(200);
    expect((await user.get("/me")).status).toBe(401);

    expect(
      (
        await user.post("/auth/sign-in/email", {
          email: "owner@example.com",
          password: "wrong wrong",
        })
      ).status,
    ).toBe(401);
    expect((await user.signIn("owner@example.com")).status).toBe(200);
    expect((await user.get("/me")).status).toBe(200);
  });
});

describe("sign-in lockout per account", () => {
  const wrong = (email: string, ip: string) =>
    setup()({ peer: ip }).post("/auth/sign-in/email", { email, password: "wrong password here" });

  it("keeps a familiar browser usable without reopening distributed guesses", async () => {
    const email = "owner@example.com";
    await setup()().signUp(email);
    const browser = setup()();
    expect((await browser.signIn(email)).status).toBe(200);
    await browser.post("/auth/sign-out", {});
    for (let i = 1; i <= 5; i++) expect((await wrong(email, `192.0.2.${i}`)).status).toBe(401);
    expect((await browser.signIn(email)).status).toBe(200);
    expect((await wrong(email, "192.0.2.99")).status).toBe(429);
    for (let i = 0; i < 5; i++)
      expect(
        (await browser.post("/auth/sign-in/email", { email, password: "incorrect" })).status,
      ).toBe(401);
    expect((await browser.signIn(email)).status).toBe(429);
  });

  it("blocks an account after repeated wrong passwords, whatever the IP", async () => {
    await setup()().signUp("owner@example.com");
    for (let i = 1; i <= 5; i++)
      expect((await wrong("owner@example.com", `192.0.2.${i}`)).status).toBe(401);
    const res = await wrong("owner@example.com", "192.0.2.99");
    expect(res.status).toBe(429);
    expect(await json(res)).toMatchObject({ code: "SIGN_IN_LOCKED", retryAfterSeconds: 30 });
    // Even the correct password is refused while the lock lasts.
    expect((await setup()({ peer: "192.0.2.50" }).signIn("owner@example.com")).status).toBe(429);
  });

  it("treats unknown emails like known ones", async () => {
    for (let i = 1; i <= 5; i++)
      expect((await wrong("nobody@example.com", `192.0.2.${i}`)).status).toBe(401);
    const res = await wrong("Nobody@Example.com", "192.0.2.77");
    expect(res.status).toBe(429);
    expect(await json(res)).toMatchObject({ code: "SIGN_IN_LOCKED" });
  });

  it("is reset by a successful sign-in", async () => {
    await setup()().signUp("owner@example.com");
    for (let i = 1; i <= 4; i++) await wrong("owner@example.com", "192.0.2.1");
    expect((await setup()().signIn("owner@example.com")).status).toBe(200);
    for (let i = 1; i <= 4; i++)
      expect((await wrong("owner@example.com", "192.0.2.1")).status).toBe(401);
  });

  it("backs off for longer after more failures and can be cleared by the operator", async () => {
    await setup()().signUp("owner@example.com");
    for (let i = 1; i <= 5; i++) await wrong("owner@example.com", "192.0.2.1");
    // Wind the lock back so the next attempt is allowed; it is then the 6th failure: 60 s.
    await database.client.exec(
      "update sign_in_attempts set locked_until = now() - interval '1 second'",
    );
    expect((await wrong("owner@example.com", "192.0.2.1")).status).toBe(401);
    const res = await wrong("owner@example.com", "192.0.2.1");
    expect(await json(res)).toMatchObject({ retryAfterSeconds: 60 });

    expect(await clearSignInAttempts(database.db, " Owner@example.com ")).toBe(true);
    expect((await setup()().signIn("owner@example.com")).status).toBe(200);
  });
});

describe("sign-in rate limit", () => {
  // Three sign-ins per 10 s and client IP. The limiter's store is shared across tests: every
  // test uses addresses of its own.
  const signIns = async (clients: (() => ReturnType<ReturnType<typeof setup>>)[]) => {
    const statuses: number[] = [];
    // A different email each time: these tests are about the IP limit, not the account lockout.
    for (const [i, client] of clients.entries())
      statuses.push((await client().signIn(`owner${i}@example.com`)).status);
    return statuses;
  };
  const limited = (proxies?: string[]) =>
    createTestApp(database.db, { rateLimit: { enabled: true }, ...(proxies && { proxies }) })
      .client;

  it("can't be bypassed with a spoofed X-Forwarded-For", async () => {
    const client = limited();
    const spoofed = (i: number) => () =>
      client({
        peer: "203.0.113.10",
        headers: {
          "x-forwarded-for": `198.51.100.${i}`,
          "x-budget-workspace-client-ip": `192.0.2.${i}`,
        },
      });
    expect(await signIns([1, 2, 3, 4].map(spoofed))).toEqual([401, 401, 401, 429]);
  });

  it("isn't shared between clients, with or without the header", async () => {
    const client = limited();
    const attacker = () => client({ peer: "203.0.113.20" });
    const spoofer = () =>
      client({ peer: "203.0.113.21", headers: { "x-forwarded-for": "203.0.113.22" } });
    expect(await signIns([attacker, attacker, attacker, attacker])).toContain(429);
    expect(await signIns([spoofer, spoofer, spoofer, spoofer])).toContain(429);
    // Neither the attacker's bucket nor the spoofed address blocks anybody else.
    const user = () => client({ peer: "203.0.113.22" });
    expect(await signIns([user])).toEqual([401]);
  });

  it("uses the client IP from a trusted proxy and ignores spoofed leading entries", async () => {
    const client = limited(["10.0.0.1"]);
    const via = (forwarded: string) => () =>
      client({ peer: "10.0.0.1", headers: { "x-forwarded-for": forwarded } });
    expect(await signIns([1, 2, 3, 4].map((i) => via(`198.51.100.${i}, 203.0.113.30`)))).toEqual([
      401, 401, 401, 429,
    ]);
    // Another client behind the same proxy has a bucket of its own.
    expect(await signIns([via("203.0.113.31")])).toEqual([401]);
  });
});

describe("password rules and change", () => {
  const OLD = "correct horse battery";
  const NEW = "another long passphrase";

  /** Fake HIBP range API: answers with the suffix of every password in `breached`. */
  function pwnedFetch(breached: string[]) {
    const calls: string[] = [];
    const fetch: typeof globalThis.fetch = async (input) => {
      calls.push(String(input));
      const rows = breached.map(
        (p) => `${createHash("sha1").update(p).digest("hex").toUpperCase().slice(5)}:42`,
      );
      return new Response(["0000000000000000000000000000000000A:0", ...rows].join("\r\n"));
    };
    return { fetch, calls };
  }

  const changePassword = (user: { post: (path: string, body?: unknown) => Promise<Response> }) =>
    user.post("/auth/change-password", {
      currentPassword: OLD,
      newPassword: NEW,
      revokeOtherSessions: true,
    });

  it("rejects passwords shorter than 12 characters on sign-up", async () => {
    const res = await setup()().post("/auth/sign-up/email", {
      email: "owner@example.com",
      name: "Olga",
      password: "eleven char",
    });
    expect(res.status).toBe(400);
    expect(await json(res)).toMatchObject({ code: "PASSWORD_TOO_SHORT" });
  });

  it("changes the password and signs out the other devices", async () => {
    const client = setup();
    const phone = client();
    await phone.signUp("owner@example.com");
    const laptop = client();
    expect((await laptop.signIn("owner@example.com")).status).toBe(200);

    expect((await changePassword(laptop)).status).toBe(200);
    expect(await database.db.select().from(knownDevices)).toHaveLength(0);

    expect((await laptop.get("/me")).status).toBe(200);
    expect((await phone.get("/me")).status).toBe(401);
    expect(
      (await client().post("/auth/sign-in/email", { email: "owner@example.com", password: OLD }))
        .status,
    ).toBe(401);
    expect(
      (await client().post("/auth/sign-in/email", { email: "owner@example.com", password: NEW }))
        .status,
    ).toBe(200);
  });

  it("refuses a wrong current password and a too short new one", async () => {
    const owner = setup()();
    await owner.signUp("owner@example.com");

    const wrong = await owner.post("/auth/change-password", {
      currentPassword: "not my password",
      newPassword: NEW,
    });
    expect(wrong.status).toBe(400);
    expect(await json(wrong)).toMatchObject({ code: "INVALID_PASSWORD" });

    const short = await owner.post("/auth/change-password", {
      currentPassword: OLD,
      newPassword: "short",
    });
    expect(await json(short)).toMatchObject({ code: "PASSWORD_TOO_SHORT" });
  });

  it("rejects breached passwords on sign-up and on change, sending only a hash prefix", async () => {
    const { fetch, calls } = pwnedFetch([NEW, "hunter2 hunter2 hunter2"]);
    const client = createTestApp(database.db, { breachCheck: { fetch } }).client;

    const signUp = await client().post("/auth/sign-up/email", {
      email: "owner@example.com",
      name: "Olga",
      password: "hunter2 hunter2 hunter2",
    });
    expect(signUp.status).toBe(400);
    expect(await json(signUp)).toMatchObject({ code: "PASSWORD_COMPROMISED" });
    const hash = createHash("sha1").update("hunter2 hunter2 hunter2").digest("hex").toUpperCase();
    expect(calls).toEqual([`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`]);

    const owner = client();
    expect((await owner.signUp("owner@example.com")).status).toBe(200);
    const change = await changePassword(owner);
    expect(change.status).toBe(400);
    expect(await json(change)).toMatchObject({ code: "PASSWORD_COMPROMISED" });
    // Still the old one.
    expect((await client().signIn("owner@example.com")).status).toBe(200);
  });

  it("accepts the password when the breach service is unreachable (fails open)", async () => {
    const errors: unknown[] = [];
    const fetch: typeof globalThis.fetch = async () => {
      throw new Error("offline");
    };
    const client = createTestApp(database.db, {
      breachCheck: { fetch, onError: (e) => errors.push(e) },
    }).client;

    expect((await client().signUp("owner@example.com")).status).toBe(200);
    expect(errors).toHaveLength(1);

    const serverError: typeof globalThis.fetch = async () => new Response("", { status: 503 });
    const other = createTestApp(database.db, { breachCheck: { fetch: serverError } }).client;
    expect((await other().signIn("owner@example.com")).status).toBe(200);
  });
});
