import { count, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { users } from "../db/schema.ts";
import { createTestApp, createTestDatabase } from "../test/harness.ts";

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

  it("is open with an invitation, once", async () => {
    const client = setup();
    const owner = client();
    await owner.signUp("owner@example.com");
    const budget = await json<{ id: string }>(await owner.post("/budgets", { name: "Home" }));
    const invite = await json<{ url: string }>(
      await owner.post(`/budgets/${budget.id}/invitations`, { role: "viewer" }),
    );
    const token = invite.url.split("/").pop();

    // The link tells what it is for, without logging in.
    const info = await json(await client().get(`/invitations/${token}`));
    expect(info).toMatchObject({ budgetName: "Home", role: "viewer" });

    const guest = client();
    const res = await guest.post(`/invitations/${token}/sign-up`, {
      name: "Gerd",
      email: "gerd@example.com",
      password: "correct horse battery",
    });
    expect(res.status).toBe(201);
    const me = await json<{
      user: { instanceRole: string };
      budgets: { id: string; role: string }[];
    }>(await guest.get("/me"));
    expect(me.user.instanceRole).toBe("member");
    expect(me.budgets).toMatchObject([{ id: budget.id, role: "viewer" }]);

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
    const budget = await json<{ id: string }>(await owner.post("/budgets", { name: "Home" }));
    const body = { name: "G", email: "gerd@example.com", password: "correct horse battery" };

    expect((await client().post("/invitations/nope/sign-up", body)).status).toBe(404);

    const forOther = await json<{ url: string }>(
      await owner.post(`/budgets/${budget.id}/invitations`, { email: "someone@example.com" }),
    );
    const otherToken = forOther.url.split("/").pop();
    expect((await client().post(`/invitations/${otherToken}/sign-up`, body)).status).toBe(403);

    const expired = await json<{ url: string; id: string }>(
      await owner.post(`/budgets/${budget.id}/invitations`, {}),
    );
    await database.client.exec("update invitations set expires_at = now() - interval '1 second'");
    const expiredToken = expired.url.split("/").pop();
    expect((await client().get(`/invitations/${expiredToken}`)).status).toBe(404);
    expect((await client().post(`/invitations/${expiredToken}/sign-up`, body)).status).toBe(404);
    const [{ n } = { n: 0 }] = await database.db.select({ n: count() }).from(users);
    expect(n).toBe(1);
  });

  it("lets an existing user join a budget with a link", async () => {
    const client = setup();
    const owner = client();
    await owner.signUp("owner@example.com");
    const guest = await (async () => {
      const other = client();
      const b = await json<{ id: string }>(await owner.post("/budgets", { name: "Seed" }));
      const inv = await json<{ url: string }>(await owner.post(`/budgets/${b.id}/invitations`, {}));
      await other.post(`/invitations/${inv.url.split("/").pop()}/sign-up`, {
        name: "Gerd",
        email: "gerd@example.com",
        password: "correct horse battery",
      });
      return other;
    })();
    const second = await json<{ id: string }>(await owner.post("/budgets", { name: "Trip" }));
    const invite = await json<{ url: string }>(
      await owner.post(`/budgets/${second.id}/invitations`, { role: "editor" }),
    );
    const token = invite.url.split("/").pop();

    expect((await client().post(`/invitations/${token}/accept`)).status).toBe(401);
    const res = await guest.post(`/invitations/${token}/accept`);

    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ budgetId: second.id });
    expect((await guest.post(`/invitations/${token}/accept`)).status).toBe(404);
    const mine = await json<{ id: string; role: string }[]>(await guest.get("/budgets"));
    expect(mine.find((b) => b.id === second.id)?.role).toBe("editor");
  });
});

describe("sessions", () => {
  it("require a valid login on every API route except health and auth", async () => {
    const client = setup();
    const anonymous = client();
    for (const [method, path] of [
      ["GET", "/me"],
      ["GET", "/budgets"],
      ["POST", "/budgets"],
      ["GET", "/budgets/00000000-0000-4000-8000-000000000000"],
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
