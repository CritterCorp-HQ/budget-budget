/** Test setup: an owner with a budget, plus people with other roles joined through invitations. */
import { expect } from "vitest";
import { createTestApp, type createTestDatabase, type TestClient } from "./harness.ts";

export const json = async <T = Record<string, unknown>>(res: Response) => (await res.json()) as T;

export interface CategoryList {
  income: { id: string; name: string };
  groups: {
    id: string;
    name: string;
    sortOrder: number;
    hidden: boolean;
    categories: {
      id: string;
      name: string;
      icon: string | null;
      sortOrder: number;
      hidden: boolean;
      paymentAccountId: string | null;
      debtAccountId: string | null;
    }[];
  }[];
}

export async function budgetWorld(
  database: Awaited<ReturnType<typeof createTestDatabase>>,
  { today }: { today?: (() => string) | undefined } = {},
) {
  const { client } = createTestApp(database.db, { today });
  const owner = client();
  await owner.signUp("owner@example.com", "Olga");
  const createBudget = async (name: string) =>
    json<{ id: string }>(await owner.post("/workspaces", { name }));
  const budget = await createBudget("Home");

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

  /** Creates a group with categories through the API and returns the resulting ids. */
  async function seed<const T extends Record<string, readonly string[]>>(
    workspaceId: string,
    groups: T,
  ) {
    const ids: Record<string, string> = {};
    for (const [groupName, names] of Object.entries(groups)) {
      let list = await json<CategoryList>(
        await owner.post(`/workspaces/${workspaceId}/category-groups`, { name: groupName }),
      );
      const group = list.groups.find((g) => g.name === groupName);
      if (!group) throw new Error("group missing");
      ids[groupName] = group.id;
      for (const name of names) {
        list = await json<CategoryList>(
          await owner.post(`/workspaces/${workspaceId}/categories`, { groupId: group.id, name }),
        );
        const category = list.groups.flatMap((g) => g.categories).find((x) => x.name === name);
        if (!category) throw new Error("category missing");
        ids[name] = category.id;
      }
    }
    const income = (
      await json<CategoryList>(await owner.get(`/workspaces/${workspaceId}/categories`))
    ).income.id;
    ids.income = income;
    return ids as Record<keyof T | T[keyof T][number] | "income", string>;
  }

  return { client, owner, budget, createBudget, join, seed };
}
