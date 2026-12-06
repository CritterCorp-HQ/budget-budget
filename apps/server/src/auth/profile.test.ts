import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { users } from "../db/schema.ts";
import { createTestApp, createTestDatabase } from "../test/harness.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

describe("changing the display name", () => {
  it("saves the trimmed name and leaves email and session alone", async () => {
    const { client } = createTestApp(database.db);
    const olga = client();
    await olga.signUp("olga@example.com", "Olga");

    const res = await olga.patch("/account/profile", { name: "  Olga M.  " });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ name: "Olga M." });

    const me = (await (await olga.get("/me")).json()) as { user: { name: string; email: string } };
    expect(me.user).toMatchObject({ name: "Olga M.", email: "olga@example.com" });
    const [row] = await database.db.select().from(users).where(eq(users.email, "olga@example.com"));
    expect(row?.name).toBe("Olga M.");
  });

  it.each(["", "   ", "x".repeat(101)])("rejects %j", async (name) => {
    const { client } = createTestApp(database.db);
    const olga = client();
    await olga.signUp("olga@example.com", "Olga");
    expect((await olga.patch("/account/profile", { name })).status).toBe(400);
    const me = (await (await olga.get("/me")).json()) as { user: { name: string } };
    expect(me.user.name).toBe("Olga");
  });

  it("requires a session", async () => {
    const { client } = createTestApp(database.db);
    expect((await client().patch("/account/profile", { name: "X" })).status).toBe(401);
  });
});
