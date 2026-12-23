/**
 * Creating a workspace: the one place where a workspace comes into existence, so it never exists
 * without its owner, and an app's starter data for a new workspace (docs/template.md#extension-points)
 * is added in the same transaction whichever way the workspace is created.
 */
import { SINGLE_PERSON_WORKSPACE_NAME } from "@budget-budget/core";
import { eq, sql } from "drizzle-orm";
import { defaultRegion } from "../budget-settings/routes.ts";
import type { Database } from "../db/client.ts";
import { budgetSettings, categories, workspaceMembers, workspaces } from "../db/schema.ts";

/** A transaction handle of {@link Database}. */
export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

export const INCOME_CATEGORY_NAME = "Ready to Assign";
/** Currency of a new budget; the owner changes it before the first account exists. */
export const DEFAULT_CURRENCY = "EUR";

/** Creates a workspace with `ownerId` as its owner. Call inside a transaction. */
export async function createWorkspace(
  tx: Tx,
  { name, ownerId }: { name: string; ownerId: string },
): Promise<{ id: string; name: string }> {
  const [created] = await tx
    .insert(workspaces)
    .values({ name })
    .returning({ id: workspaces.id, name: workspaces.name });
  if (!created) throw new Error("workspace insert returned no row");
  await tx
    .insert(workspaceMembers)
    .values({ workspaceId: created.id, userId: ownerId, role: "owner" });
  // The app's starter data for a new workspace goes here: its budget settings and income category.
  await tx.insert(budgetSettings).values({
    workspaceId: created.id,
    currency: DEFAULT_CURRENCY,
    inflationRegion: defaultRegion(DEFAULT_CURRENCY),
  });
  await tx
    .insert(categories)
    .values({ workspaceId: created.id, kind: "income", name: INCOME_CATEGORY_NAME });
  return created;
}

/**
 * Single-person mode: gives the user their workspace if they have none yet. Never creates a
 * second one, also not for concurrent calls: they wait for each other on the user's row.
 */
export async function ensureOwnWorkspace(db: Database, userId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`select 1 from users where id = ${userId} for update`);
    const [existing] = await tx
      .select({ id: workspaceMembers.workspaceId })
      .from(workspaceMembers)
      .where(eq(workspaceMembers.userId, userId))
      .limit(1);
    if (existing) return;
    await createWorkspace(tx, { name: SINGLE_PERSON_WORKSPACE_NAME, ownerId: userId });
  });
}
