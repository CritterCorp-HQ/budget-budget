/**
 * Payment categories of credit card accounts (ADR 0016): enabling creates a category linked to
 * the account, disabling removes the link (and the category, when nothing refers to it).
 */
import { and, eq, sql } from "drizzle-orm";
import { type Database, executedRows } from "../db/client.ts";
import { categories, categoryGroups, transactionSplits, transactions } from "../db/schema.ts";

/** Name of the group the payment categories are created in (UI German first, like the starter set). */
export const PAYMENT_GROUP_NAME = "Kreditkartenzahlungen";

type Tx = Pick<Database, "select" | "insert" | "update" | "delete" | "execute">;

/** Creates the payment category of the account unless it exists. Returns its id. */
export async function enablePaymentCategory(
  tx: Tx,
  workspaceId: string,
  account: { id: string; name: string },
): Promise<string> {
  const [existing] = await tx
    .select({ id: categories.id })
    .from(categories)
    .where(eq(categories.paymentAccountId, account.id));
  if (existing) return existing.id;

  // Same group as the other payment categories, even if the user renamed or moved it; else the
  // group by its default name; else a new one at the end.
  const [sibling] = await tx
    .select({ groupId: categories.groupId })
    .from(categories)
    .where(
      and(eq(categories.workspaceId, workspaceId), sql`${categories.paymentAccountId} is not null`),
    )
    .limit(1);
  let groupId = sibling?.groupId ?? null;
  if (!groupId) {
    const [named] = await tx
      .select({ id: categoryGroups.id })
      .from(categoryGroups)
      .where(
        and(
          eq(categoryGroups.workspaceId, workspaceId),
          eq(categoryGroups.name, PAYMENT_GROUP_NAME),
        ),
      )
      .limit(1);
    groupId = named?.id ?? null;
  }
  if (!groupId) {
    const [last] = await tx
      .select({ n: sql<number>`coalesce(max(${categoryGroups.sortOrder}) + 1, 0)::int` })
      .from(categoryGroups)
      .where(eq(categoryGroups.workspaceId, workspaceId));
    const [group] = await tx
      .insert(categoryGroups)
      .values({ workspaceId, name: PAYMENT_GROUP_NAME, sortOrder: last?.n ?? 0 })
      .returning({ id: categoryGroups.id });
    if (!group) throw new Error("group insert returned no row");
    groupId = group.id;
  }
  const [order] = await tx
    .select({ n: sql<number>`coalesce(max(${categories.sortOrder}) + 1, 0)::int` })
    .from(categories)
    .where(eq(categories.groupId, groupId));
  const [created] = await tx
    .insert(categories)
    .values({
      workspaceId,
      groupId,
      name: account.name,
      sortOrder: order?.n ?? 0,
      paymentAccountId: account.id,
    })
    .returning({ id: categories.id });
  if (!created) throw new Error("category insert returned no row");
  return created.id;
}

/**
 * Removes the link. The category is deleted when nothing refers to it (no transactions, split
 * lines, scheduled transactions, rules or assigned money); otherwise it stays as a regular one.
 */
export async function disablePaymentCategory(tx: Tx, accountId: string): Promise<void> {
  const [row] = await tx
    .select({ id: categories.id, groupId: categories.groupId })
    .from(categories)
    .where(eq(categories.paymentAccountId, accountId));
  if (!row) return;
  await tx.update(categories).set({ paymentAccountId: null }).where(eq(categories.id, row.id));
  const used = await tx.execute(sql`
    select 1 where
      exists (select 1 from category_months where category_id = ${row.id} and assigned <> 0)
      or exists (select 1 from ${transactions} where ${transactions.categoryId} = ${row.id})
      or exists (select 1 from ${transactionSplits} where ${transactionSplits.categoryId} = ${row.id})
      or exists (select 1 from scheduled_transactions where category_id = ${row.id})
      or exists (select 1 from payee_rules where set_category_id = ${row.id})`);
  if (executedRows(used).length > 0) return;
  await tx.delete(categories).where(eq(categories.id, row.id)); // cascades months and target
  // Drop the default group again when it is empty now.
  if (row.groupId) {
    await tx.execute(sql`
      delete from category_groups g where g.id = ${row.groupId} and g.name = ${PAYMENT_GROUP_NAME}
      and not exists (select 1 from categories where group_id = g.id)`);
  }
}
