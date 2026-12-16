import { SINGLE_PERSON_WORKSPACE_NAME } from "@budget-budget/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { workspaces } from "../db/schema.ts";
import { createTestApp, createTestDatabase } from "../test/harness.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

const json = async <T = Record<string, unknown>>(res: Response) => (await res.json()) as T;

interface Me {
  workspaces: { id: string; name: string; role: string }[];
  singlePerson: boolean;
}

async function owner() {
  const { client } = createTestApp(database.db, { singlePerson: true });
  const person = client();
  expect((await person.signUp("owner@example.com", "Olga")).status).toBe(200);
  return person;
}

describe("single-person mode", () => {
  it("gives the account its workspace the first time the app asks", async () => {
    const person = await owner();
    const me = await json<Me>(await person.get("/me"));
    expect(me.singlePerson).toBe(true);
    expect(me.workspaces).toEqual([
      { id: expect.any(String), name: SINGLE_PERSON_WORKSPACE_NAME, role: "owner" },
    ]);
  });

  it("never creates a second workspace, also not for concurrent requests", async () => {
    const person = await owner();
    await Promise.all([person.get("/me"), person.get("/me"), person.get("/me")]);
    await person.get("/me");
    expect(await database.db.select().from(workspaces)).toHaveLength(1);
  });

  it("lets the owner rename the workspace", async () => {
    const person = await owner();
    const [own] = (await json<Me>(await person.get("/me"))).workspaces;
    const res = await person.patch(`/workspaces/${own?.id}`, { name: "Morgenpost" });
    expect(res.status).toBe(200);
    expect((await json<Me>(await person.get("/me"))).workspaces).toMatchObject([
      { name: "Morgenpost" },
    ]);
  });

  it("refuses creating and deleting workspaces and inviting people", async () => {
    const person = await owner();
    const [own] = (await json<Me>(await person.get("/me"))).workspaces;

    const created = await person.post("/workspaces", { name: "Second" });
    expect(created.status).toBe(403);
    expect(await json(created)).toEqual({ error: "single_person" });
    expect((await person.delete(`/workspaces/${own?.id}`)).status).toBe(403);
    expect((await person.post(`/workspaces/${own?.id}/invitations`, {})).status).toBe(403);
    expect(await database.db.select().from(workspaces)).toHaveLength(1);
  });

  it("lets nobody in through an invitation left from before", async () => {
    // Created while the app still shared workspaces.
    const shared = createTestApp(database.db).client();
    await shared.signUp("owner@example.com", "Olga");
    const home = await json<{ id: string }>(await shared.post("/workspaces", { name: "Home" }));
    const invite = await json<{ url: string }>(
      await shared.post(`/workspaces/${home.id}/invitations`, {}),
    );
    const token = invite.url.split("/").pop();

    const { client } = createTestApp(database.db, { singlePerson: true });
    const stranger = client();
    expect((await stranger.get(`/invitations/${token}`)).status).toBe(404);
    const signUp = await stranger.post(`/invitations/${token}/sign-up`, {
      name: "Mallory",
      email: "mallory@example.com",
      password: "correct horse battery",
    });
    expect(signUp.status).toBe(404);
    expect((await stranger.signIn("mallory@example.com")).status).not.toBe(200);

    const person = client();
    await person.signIn("owner@example.com");
    expect((await person.post(`/invitations/${token}/accept`)).status).toBe(404);
  });

  it("is off unless the app switches it on", async () => {
    const person = createTestApp(database.db).client();
    await person.signUp("owner@example.com", "Olga");
    const me = await json<Me>(await person.get("/me"));
    expect(me).toMatchObject({ singlePerson: false, workspaces: [] });
  });
});
