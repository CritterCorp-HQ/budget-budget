/**
 * Category groups and categories of a budget (docs/domain/data-model.md#categories).
 *
 * - Read: viewer. Write: editor.
 * - The built-in income category is returned separately by the listing: it belongs to no group and
 *   can't be renamed, hidden, moved, deleted or assigned to (`kind = 'income'`).
 * - Every write answers with the full listing (same shape as `GET .../categories`), so the UI
 *   can replace its cache without a second request.
 * - Ids in paths and bodies are always resolved within the budget; an id of another budget is
 *   indistinguishable from one that doesn't exist.
 * - Deleting a category that has transactions or assigned money requires a replacement category
 *   that takes both over (docs/domain/budgeting.md#deleting-a-category).
 * - Writes lock the budget row, which serializes concurrent structure changes of one budget.
 */
import { iconsFromNames, isCategoryIcon } from "@budget-budget/core";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { authMiddleware, SessionEnv } from "../auth/middleware.ts";
import { type Database, executedRows } from "../db/client.ts";
import { categories, categoryGroups, transactions } from "../db/schema.ts";
import { isUuid } from "../lib/uuid.ts";
import { jsonBody, queryParams } from "../lib/validate.ts";
import { TransferRejection } from "../transactions/transfers.ts";
import { disableDebtCategory, enableDebtCategory } from "./debt.ts";
import { starterSet } from "./starter.ts";

const name = z.string().trim().min(1).max(100);
const id = z.uuid();
// One emoji; null clears it.
const icon = z.string().refine(isCategoryIcon, "not a single emoji").nullable();

const createGroup = z.object({ name });
const updateGroup = z
  .object({ name: name.optional(), hidden: z.boolean().optional() })
  .refine((v) => v.name !== undefined || v.hidden !== undefined);
const createCategory = z.object({ groupId: id, name });
const updateCategory = z
  .object({
    name: name.optional(),
    icon: icon.optional(),
    hidden: z.boolean().optional(),
    groupId: id.optional(),
    // Index among the target group's categories (hidden ones included); needs `groupId`.
    position: z.number().int().min(0).max(1000).optional(),
  })
  .refine(
    (v) =>
      v.name !== undefined ||
      v.icon !== undefined ||
      v.hidden !== undefined ||
      v.groupId !== undefined,
  )
  .refine((v) => v.position === undefined || v.groupId !== undefined);
const order = z.object({ ids: z.array(id).max(1000) });
/** The tracking account a category is linked to (ADR 0020); null removes the link. */
const debtAccount = z.object({ accountId: id.nullable() });
const deleteQuery = z.object({ replacementId: id.optional() });
const starter = z.object({ language: z.enum(["de", "en"]).default("de") });

type Reader = Pick<Database, "select">;

/** The listing shape shared with the accounts/transactions UI (category picker). */
export async function listCategories(db: Reader, workspaceId: string) {
  const [groupRows, categoryRows] = await Promise.all([
    db
      .select({
        id: categoryGroups.id,
        name: categoryGroups.name,
        sortOrder: categoryGroups.sortOrder,
        hidden: categoryGroups.hidden,
      })
      .from(categoryGroups)
      .where(eq(categoryGroups.workspaceId, workspaceId))
      .orderBy(asc(categoryGroups.sortOrder), asc(categoryGroups.name)),
    db
      .select({
        id: categories.id,
        kind: categories.kind,
        groupId: categories.groupId,
        name: categories.name,
        icon: categories.icon,
        sortOrder: categories.sortOrder,
        hidden: categories.hidden,
        paymentAccountId: categories.paymentAccountId,
        debtAccountId: categories.debtAccountId,
      })
      .from(categories)
      .where(eq(categories.workspaceId, workspaceId))
      .orderBy(asc(categories.sortOrder), asc(categories.name)),
  ]);

  const income = categoryRows.find((row) => row.kind === "income");
  if (!income) throw new Error(`budget ${workspaceId} has no income category`);
  const groups = groupRows.map((group) => ({
    ...group,
    categories: categoryRows
      .filter((row) => row.kind === "regular" && row.groupId === group.id)
      .map(({ id, name, icon, sortOrder, hidden, paymentAccountId, debtAccountId }) => ({
        id,
        name,
        icon,
        sortOrder,
        hidden,
        paymentAccountId,
        debtAccountId,
      })),
  }));
  return { income: { id: income.id, name: income.name }, groups };
}

/** A regular (not income) category of this budget, or undefined. */
export async function findRegularCategory(tx: Reader, workspaceId: string, categoryId: string) {
  const [row] = await tx
    .select({
      id: categories.id,
      groupId: categories.groupId,
      paymentAccountId: categories.paymentAccountId,
      debtAccountId: categories.debtAccountId,
    })
    .from(categories)
    .where(
      and(
        eq(categories.id, categoryId),
        eq(categories.workspaceId, workspaceId),
        eq(categories.kind, "regular"),
      ),
    );
  return row;
}

async function groupExists(tx: Reader, workspaceId: string, groupId: string) {
  const [row] = await tx
    .select({ id: categoryGroups.id })
    .from(categoryGroups)
    .where(and(eq(categoryGroups.id, groupId), eq(categoryGroups.workspaceId, workspaceId)));
  return row !== undefined;
}

async function nextGroupOrder(tx: Reader, workspaceId: string) {
  const [row] = await tx
    .select({ n: sql<number>`coalesce(max(${categoryGroups.sortOrder}) + 1, 0)::int` })
    .from(categoryGroups)
    .where(eq(categoryGroups.workspaceId, workspaceId));
  return row?.n ?? 0;
}

async function nextCategoryOrder(tx: Reader, groupId: string) {
  const [row] = await tx
    .select({ n: sql<number>`coalesce(max(${categories.sortOrder}) + 1, 0)::int` })
    .from(categories)
    .where(eq(categories.groupId, groupId));
  return row?.n ?? 0;
}

const lockBudget = (tx: Pick<Database, "execute">, workspaceId: string) =>
  tx.execute(sql`select 1 from workspaces where id = ${workspaceId} for update`);

export function categoryRoutes({
  db,
  mw: { requireAccess, requireWorkspaceRole },
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
}) {
  const notFound = { error: "not_found" as const };
  const invalidReference = (field: string) => ({ error: "invalid_reference" as const, field });
  const reply = (workspaceId: string) => listCategories(db, workspaceId);

  return (
    new Hono<SessionEnv>()
      .use("*", requireAccess)
      .get("/:workspaceId/categories", requireWorkspaceRole("viewer"), async (c) =>
        c.json(await reply(c.get("workspace").id)),
      )

      // --- Starter set -----------------------------------------------------------
      .post(
        "/:workspaceId/categories/starter",
        requireWorkspaceRole("editor"),
        jsonBody(starter),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const set = starterSet[c.req.valid("json").language];
          const created = await db.transaction(async (tx) => {
            await lockBudget(tx, workspaceId);
            const [existing] = await tx
              .select({ id: categoryGroups.id })
              .from(categoryGroups)
              .where(eq(categoryGroups.workspaceId, workspaceId))
              .limit(1);
            if (existing) return false;
            for (const [groupIndex, group] of set.entries()) {
              const [row] = await tx
                .insert(categoryGroups)
                .values({ workspaceId, name: group.name, sortOrder: groupIndex })
                .returning({ id: categoryGroups.id });
              if (!row) throw new Error("group insert returned no row");
              await tx.insert(categories).values(
                group.categories.map((categoryName, index) => ({
                  workspaceId,
                  groupId: row.id,
                  name: categoryName,
                  sortOrder: index,
                })),
              );
            }
            return true;
          });
          if (!created) return c.json({ error: "not_empty" as const }, 409);
          return c.json(await reply(workspaceId), 201);
        },
      )

      // --- Groups ----------------------------------------------------------------
      .post(
        "/:workspaceId/category-groups",
        requireWorkspaceRole("editor"),
        jsonBody(createGroup),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          await db.transaction(async (tx) => {
            await lockBudget(tx, workspaceId);
            await tx.insert(categoryGroups).values({
              workspaceId,
              name: c.req.valid("json").name,
              sortOrder: await nextGroupOrder(tx, workspaceId),
            });
          });
          return c.json(await reply(workspaceId), 201);
        },
      )
      // `ids` must be exactly the budget's groups, in the new order.
      .put(
        "/:workspaceId/category-groups/order",
        requireWorkspaceRole("editor"),
        jsonBody(order),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const { ids } = c.req.valid("json");
          const ok = await db.transaction(async (tx) => {
            await lockBudget(tx, workspaceId);
            const current = await tx
              .select({ id: categoryGroups.id })
              .from(categoryGroups)
              .where(eq(categoryGroups.workspaceId, workspaceId));
            if (!isPermutation(ids, current)) return false;
            await applyOrder(tx, "category_groups", ids);
            return true;
          });
          if (!ok) return c.json({ error: "order_mismatch" as const }, 409);
          return c.json(await reply(workspaceId));
        },
      )
      .patch(
        "/:workspaceId/category-groups/:groupId",
        requireWorkspaceRole("editor"),
        jsonBody(updateGroup),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const groupId = c.req.param("groupId");
          if (!isUuid(groupId)) return c.json(notFound, 404);
          const { name, hidden } = c.req.valid("json");
          const updated = await db
            .update(categoryGroups)
            .set({
              ...(name !== undefined && { name }),
              ...(hidden !== undefined && { hidden }),
            })
            .where(and(eq(categoryGroups.id, groupId), eq(categoryGroups.workspaceId, workspaceId)))
            .returning({ id: categoryGroups.id });
          if (updated.length === 0) return c.json(notFound, 404);
          return c.json(await reply(workspaceId));
        },
      )
      .delete(
        "/:workspaceId/category-groups/:groupId",
        requireWorkspaceRole("editor"),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const groupId = c.req.param("groupId");
          if (!isUuid(groupId)) return c.json(notFound, 404);
          const result = await db.transaction(async (tx) => {
            await lockBudget(tx, workspaceId);
            if (!(await groupExists(tx, workspaceId, groupId))) return "not_found" as const;
            const [child] = await tx
              .select({ id: categories.id })
              .from(categories)
              .where(eq(categories.groupId, groupId))
              .limit(1);
            if (child) return "not_empty" as const;
            await tx.delete(categoryGroups).where(eq(categoryGroups.id, groupId));
            return "ok" as const;
          });
          if (result === "not_found") return c.json(notFound, 404);
          if (result === "not_empty") return c.json({ error: "group_not_empty" as const }, 409);
          return c.json(await reply(workspaceId));
        },
      )
      // `ids` must be exactly the group's categories, in the new order.
      .put(
        "/:workspaceId/category-groups/:groupId/categories/order",
        requireWorkspaceRole("editor"),
        jsonBody(order),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const groupId = c.req.param("groupId");
          if (!isUuid(groupId)) return c.json(notFound, 404);
          const { ids } = c.req.valid("json");
          const result = await db.transaction(async (tx) => {
            await lockBudget(tx, workspaceId);
            if (!(await groupExists(tx, workspaceId, groupId))) return "not_found" as const;
            const current = await tx
              .select({ id: categories.id })
              .from(categories)
              .where(eq(categories.groupId, groupId));
            if (!isPermutation(ids, current)) return "mismatch" as const;
            await applyOrder(tx, "categories", ids);
            return "ok" as const;
          });
          if (result === "not_found") return c.json(notFound, 404);
          if (result === "mismatch") return c.json({ error: "order_mismatch" as const }, 409);
          return c.json(await reply(workspaceId));
        },
      )

      // --- Categories ------------------------------------------------------------
      .post(
        "/:workspaceId/categories",
        requireWorkspaceRole("editor"),
        jsonBody(createCategory),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const { groupId, name } = c.req.valid("json");
          const ok = await db.transaction(async (tx) => {
            await lockBudget(tx, workspaceId);
            if (!(await groupExists(tx, workspaceId, groupId))) return false;
            await tx.insert(categories).values({
              workspaceId,
              groupId,
              name,
              sortOrder: await nextCategoryOrder(tx, groupId),
            });
            return true;
          });
          if (!ok) return c.json(invalidReference("groupId"), 400);
          return c.json(await reply(workspaceId), 201);
        },
      )
      // Moving to another group (`groupId`) appends the category to that group, or inserts it at
      // `position` (also within its own group) and renumbers that group, in one transaction.
      .patch(
        "/:workspaceId/categories/:categoryId",
        requireWorkspaceRole("editor"),
        jsonBody(updateCategory),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const categoryId = c.req.param("categoryId");
          if (!isUuid(categoryId)) return c.json(notFound, 404);
          const { name, icon, hidden, groupId, position } = c.req.valid("json");
          const result = await db.transaction(async (tx) => {
            await lockBudget(tx, workspaceId);
            // The income category is not "regular": it can't be changed at all.
            const category = await findRegularCategory(tx, workspaceId, categoryId);
            if (!category) return "not_found" as const;
            let moveTo: { groupId: string; sortOrder: number } | undefined;
            if (groupId !== undefined && groupId !== category.groupId) {
              if (!(await groupExists(tx, workspaceId, groupId))) return "bad_group" as const;
              moveTo = { groupId, sortOrder: await nextCategoryOrder(tx, groupId) };
            }
            const changes = {
              ...(name !== undefined && { name }),
              ...(icon !== undefined && { icon }),
              ...(hidden !== undefined && { hidden }),
              ...moveTo,
            };
            // Nothing to write when only the current group was named.
            if (Object.keys(changes).length > 0) {
              await tx.update(categories).set(changes).where(eq(categories.id, categoryId));
            }
            if (groupId !== undefined && position !== undefined) {
              const siblings = await tx
                .select({ id: categories.id })
                .from(categories)
                .where(and(eq(categories.groupId, groupId), ne(categories.id, categoryId)))
                .orderBy(asc(categories.sortOrder), asc(categories.name));
              const ids = siblings.map((row) => row.id);
              ids.splice(Math.min(position, ids.length), 0, categoryId);
              await applyOrder(tx, "categories", ids);
            }
            return "ok" as const;
          });
          if (result === "not_found") return c.json(notFound, 404);
          if (result === "bad_group") return c.json(invalidReference("groupId"), 400);
          return c.json(await reply(workspaceId));
        },
      )
      // Moves the leading emoji of every category name without an icon to `icon` (whole budget, one
      // transaction). Answers with the listing; categories without such a name are untouched.
      .post(
        "/:workspaceId/categories/icons-from-names",
        requireWorkspaceRole("editor"),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          await db.transaction(async (tx) => {
            await lockBudget(tx, workspaceId);
            const rows = await tx
              .select({
                id: categories.id,
                name: categories.name,
                icon: categories.icon,
                paymentAccountId: categories.paymentAccountId,
              })
              .from(categories)
              // A card's payment category is matched to the account by name (ADR 0016): leave it.
              .where(and(eq(categories.workspaceId, workspaceId), eq(categories.kind, "regular")));
            const changes = iconsFromNames(rows.filter((row) => row.paymentAccountId === null));
            for (const change of changes) {
              await tx
                .update(categories)
                .set({ icon: change.icon, name: change.name })
                .where(eq(categories.id, change.id));
            }
          });
          return c.json(await reply(workspaceId));
        },
      )
      // Links the category to a tracking account (a loan) or removes the link (ADR 0020). Linking
      // turns the category's transactions into transfers to the account, in one transaction;
      // the answer is the listing plus how many were converted or adjusted.
      .put(
        "/:workspaceId/categories/:categoryId/debt-account",
        requireWorkspaceRole("editor"),
        jsonBody(debtAccount),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const categoryId = c.req.param("categoryId");
          if (!isUuid(categoryId)) return c.json(notFound, 404);
          const { accountId } = c.req.valid("json");
          const result = await db
            .transaction(async (tx) => {
              await lockBudget(tx, workspaceId);
              if (accountId === null) {
                if (!(await findRegularCategory(tx, workspaceId, categoryId))) {
                  return { failure: notFound, status: 404 as const };
                }
                await disableDebtCategory(tx, categoryId);
                return { done: { converted: 0, adjusted: 0 } };
              }
              const enabled = await enableDebtCategory(tx, workspaceId, categoryId, accountId);
              if (enabled.ok) return { done: enabled.result };
              switch (enabled.error) {
                case "category_not_found":
                  return { failure: notFound, status: 404 as const };
                case "account_not_found":
                  return { failure: invalidReference("accountId"), status: 400 as const };
                case "not_a_tracking_account":
                  return { failure: { error: enabled.error }, status: 400 as const };
                default:
                  return { failure: { error: enabled.error }, status: 409 as const };
              }
            })
            .catch((error) => {
              if (error instanceof TransferRejection) {
                return { failure: error.failure, status: error.status };
              }
              throw error;
            });
          if ("failure" in result) return c.json(result.failure, result.status);
          return c.json({ ...(await reply(workspaceId)), ...result.done });
        },
      )
      // `?replacementId=…`: the category that takes over transactions and assigned money.
      .delete(
        "/:workspaceId/categories/:categoryId",
        requireWorkspaceRole("editor"),
        queryParams(deleteQuery),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const categoryId = c.req.param("categoryId");
          if (!isUuid(categoryId)) return c.json(notFound, 404);
          const { replacementId } = c.req.valid("query");
          const result = await db.transaction(async (tx) => {
            await lockBudget(tx, workspaceId);
            const category = await findRegularCategory(tx, workspaceId, categoryId);
            if (!category) return "not_found" as const;
            // A card's payment category goes with turning it off in the account (ADR 0016).
            if (category.paymentAccountId) return "payment_category" as const;
            // Its transactions are transfers to the loan: unlink the category first (ADR 0020).
            if (category.debtAccountId) return "debt_category" as const;

            if (replacementId === undefined) {
              const [usedByTransaction] = await tx
                .select({ id: transactions.id })
                .from(transactions)
                .where(eq(transactions.categoryId, categoryId))
                .limit(1);
              const assigned = await tx.execute(
                sql`select 1 from category_months where category_id = ${categoryId} and assigned <> 0 limit 1`,
              );
              if (usedByTransaction || executedRows(assigned).length > 0) {
                return "replacement_required" as const;
              }
            } else {
              const replacement = await findRegularCategory(tx, workspaceId, replacementId);
              if (replacementId === categoryId || !replacement) return "bad_replacement" as const;
              // Moving transactions into a debt category would have to turn them into transfers.
              if (replacement.debtAccountId) return "debt_category" as const;
              await tx
                .update(transactions)
                .set({ categoryId: replacementId })
                .where(eq(transactions.categoryId, categoryId));
              // Merge per month by adding the amounts.
              await tx.execute(sql`
              insert into category_months (category_id, month, assigned)
              select ${replacementId}::uuid, month, assigned from category_months
              where category_id = ${categoryId} and assigned <> 0
              on conflict (category_id, month)
              do update set assigned = category_months.assigned + excluded.assigned`);
            }
            await tx.delete(categories).where(eq(categories.id, categoryId)); // cascades category_months
            return "ok" as const;
          });
          if (result === "not_found") return c.json(notFound, 404);
          if (result === "payment_category") {
            return c.json({ error: "payment_category" as const }, 409);
          }
          if (result === "debt_category") return c.json({ error: "debt_category" as const }, 409);
          if (result === "replacement_required") {
            return c.json({ error: "replacement_required" as const }, 409);
          }
          if (result === "bad_replacement") return c.json(invalidReference("replacementId"), 400);
          return c.json(await reply(workspaceId));
        },
      )
  );
}

function isPermutation(ids: readonly string[], current: readonly { id: string }[]) {
  if (ids.length !== current.length || new Set(ids).size !== ids.length) return false;
  const known = new Set(current.map((row) => row.id));
  return ids.every((id) => known.has(id));
}

/** Sets `sort_order` to the position in `ids` with one statement. */
async function applyOrder(
  tx: Pick<Database, "execute">,
  table: "category_groups" | "categories",
  ids: readonly string[],
) {
  if (ids.length === 0) return;
  const cases = sql.join(
    ids.map((id, index) => sql`when id = ${id}::uuid then ${index}::int`),
    sql` `,
  );
  const list = sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  await tx.execute(
    sql`update ${sql.identifier(table)} set sort_order = case ${cases} end where id in (${list})`,
  );
}
