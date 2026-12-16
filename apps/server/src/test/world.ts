/**
 * Test fixture: an owner with a workspace "Home" and a second workspace "Other", plus people with
 * every role in "Home" and an outsider who only belongs to "Other" (for cross-workspace checks).
 */
import { expect } from "vitest";
import type { createTestDatabase, TestClient } from "./harness.ts";
import { createTestApp } from "./harness.ts";

export const json = async <T = Record<string, unknown>>(res: Response) => (await res.json()) as T;

export async function createWorld(
  database: Awaited<ReturnType<typeof createTestDatabase>>,
  { today }: { today?: (() => string) | undefined } = {},
) {
  const { client } = createTestApp(database.db, { today });
  const owner = client();
  await owner.signUp("owner@example.com", "Olga");
  const home = await json<{ id: string }>(await owner.post("/workspaces", { name: "Home" }));
  const other = await json<{ id: string }>(await owner.post("/workspaces", { name: "Other" }));

  async function join(workspaceId: string, role: "editor" | "viewer", email: string) {
    const invite = await json<{ url: string }>(
      await owner.post(`/workspaces/${workspaceId}/invitations`, { role }),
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

  return {
    owner,
    home: home.id,
    other: other.id,
    editor: await join(home.id, "editor", "editor@example.com"),
    viewer: await join(home.id, "viewer", "viewer@example.com"),
    /** Member of "Other" only. */
    outsider: (await join(other.id, "viewer", "outsider@example.com")) as TestClient,
  };
}

export type World = Awaited<ReturnType<typeof createWorld>>;
