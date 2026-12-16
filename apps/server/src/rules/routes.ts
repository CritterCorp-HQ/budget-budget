/**
 * `/api/workspaces/:workspaceId/rules`: payee and category rules for imported transactions
 * (docs/domain/data-model.md#rules). Viewers read and try rules out, editors write. The importer
 * applies them; this module only manages them.
 */
import { applyRules, type Rule } from "@budget-budget/core";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { authMiddleware, SessionEnv } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import { accounts, categories, payeeRules, payees, ruleField, ruleOperator } from "../db/schema.ts";
import { minorUnits } from "../lib/schemas.ts";
import { jsonBody } from "../lib/validate.ts";
import { payeeByName, type Tx } from "../transactions/payees.ts";

const condition = {
  field: z.enum(ruleField.enumValues),
  operator: z.enum(ruleOperator.enumValues),
  value: z.string().trim().min(1).max(200),
  amount: minorUnits.nullable(),
};
const actions = {
  setPayeeId: z.uuid().nullable().optional(),
  setPayeeName: z.string().trim().min(1).max(200).optional(),
  setTransferAccountId: z.uuid().nullable().optional(),
  setCategoryId: z.uuid().nullable().optional(),
};
const exclusive = (r: {
  setPayeeId?: unknown;
  setPayeeName?: unknown;
  setTransferAccountId?: unknown;
}) => [r.setPayeeId, r.setPayeeName, r.setTransferAccountId].filter(Boolean).length <= 1;
const exclusiveMessage = "setPayeeId, setPayeeName and setTransferAccountId are mutually exclusive";

const createRule = z
  .object({ ...condition, amount: condition.amount.optional(), ...actions })
  .refine(exclusive, exclusiveMessage);
const updateRule = z
  .object({
    field: condition.field.optional(),
    operator: condition.operator.optional(),
    value: condition.value.optional(),
    amount: condition.amount.optional(),
    ...actions,
  })
  .refine(exclusive, exclusiveMessage);
const reorderRules = z.object({ ids: z.array(z.uuid()).min(1).max(1000) });
const tryRules = z.object({
  payee: z.string().max(500).nullable().optional(),
  memo: z.string().max(2000).nullable().optional(),
  amount: minorUnits.default(0),
});

export function ruleRoutes({
  db,
  mw: { requireAccess, requireWorkspaceRole },
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
}) {
  /** Rules in checking order, with the names of what they set. */
  async function listRules(workspaceId: string, ruleId?: string) {
    return db
      .select({
        id: payeeRules.id,
        field: payeeRules.field,
        operator: payeeRules.operator,
        value: payeeRules.value,
        amount: payeeRules.amount,
        setPayeeId: payeeRules.setPayeeId,
        setPayeeName: payees.name,
        setTransferAccountId: payeeRules.setTransferAccountId,
        setTransferAccountName: accounts.name,
        setCategoryId: payeeRules.setCategoryId,
        setCategoryName: categories.name,
        setCategoryIcon: categories.icon,
        sortOrder: payeeRules.sortOrder,
      })
      .from(payeeRules)
      .leftJoin(payees, eq(payees.id, payeeRules.setPayeeId))
      .leftJoin(accounts, eq(accounts.id, payeeRules.setTransferAccountId))
      .leftJoin(categories, eq(categories.id, payeeRules.setCategoryId))
      .where(
        and(
          eq(payeeRules.workspaceId, workspaceId),
          ruleId ? eq(payeeRules.id, ruleId) : undefined,
        ),
      )
      .orderBy(asc(payeeRules.sortOrder), asc(payeeRules.createdAt), asc(payeeRules.id));
  }

  async function ruleIdsInOrder(client: Database | Tx, workspaceId: string) {
    const rows = await client
      .select({ id: payeeRules.id })
      .from(payeeRules)
      .where(eq(payeeRules.workspaceId, workspaceId))
      .orderBy(asc(payeeRules.sortOrder), asc(payeeRules.createdAt), asc(payeeRules.id));
    return rows.map((r) => r.id);
  }

  const notFound = { error: "not_found" as const };
  const invalidReference = { error: "invalid_reference" as const };
  const noAction = { error: "no_action" as const };
  const uuid = z.uuid();

  const ownPayee = async (workspaceId: string, id: string) =>
    (
      await db
        .select({ id: payees.id })
        .from(payees)
        .where(and(eq(payees.workspaceId, workspaceId), eq(payees.id, id)))
    ).length > 0;
  const ownAccount = async (workspaceId: string, id: string) =>
    (
      await db
        .select({ id: accounts.id })
        .from(accounts)
        .where(and(eq(accounts.workspaceId, workspaceId), eq(accounts.id, id)))
    ).length > 0;
  // Regular categories and the income category ("Ready to Assign") both belong to the budget.
  const ownCategory = async (workspaceId: string, id: string) =>
    (
      await db
        .select({ id: categories.id })
        .from(categories)
        .where(and(eq(categories.workspaceId, workspaceId), eq(categories.id, id)))
    ).length > 0;

  return (
    new Hono<SessionEnv>()
      .use("*", requireAccess)
      .get("/:workspaceId/rules", requireWorkspaceRole("viewer"), async (c) =>
        c.json({ rules: await listRules(c.get("workspace").id) }),
      )
      .post(
        "/:workspaceId/rules",
        requireWorkspaceRole("editor"),
        jsonBody(createRule),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const input = c.req.valid("json");
          if (
            !input.setPayeeId &&
            !input.setPayeeName &&
            !input.setTransferAccountId &&
            !input.setCategoryId
          )
            return c.json(noAction, 400);
          if (input.setPayeeId && !(await ownPayee(workspaceId, input.setPayeeId)))
            return c.json(invalidReference, 400);
          if (
            input.setTransferAccountId &&
            !(await ownAccount(workspaceId, input.setTransferAccountId))
          )
            return c.json(invalidReference, 400);
          if (input.setCategoryId && !(await ownCategory(workspaceId, input.setCategoryId)))
            return c.json(invalidReference, 400);
          const id = await db.transaction(async (tx) => {
            const setPayeeId = input.setPayeeName
              ? ((await payeeByName(tx, workspaceId, input.setPayeeName)) ?? null)
              : (input.setPayeeId ?? null);
            const [last] = await tx
              .select({ max: sql<number>`coalesce(max(${payeeRules.sortOrder}), -1)::int` })
              .from(payeeRules)
              .where(eq(payeeRules.workspaceId, workspaceId));
            const [created] = await tx
              .insert(payeeRules)
              .values({
                workspaceId,
                sortOrder: (last?.max ?? -1) + 1,
                field: input.field,
                operator: input.operator,
                value: input.value,
                amount: input.amount ?? null,
                setPayeeId,
                setTransferAccountId: input.setTransferAccountId ?? null,
                setCategoryId: input.setCategoryId ?? null,
              })
              .returning({ id: payeeRules.id });
            if (!created) throw new Error("rule insert returned nothing");
            return created.id;
          });
          const [rule] = await listRules(workspaceId, id);
          return c.json(rule, 201);
        },
      )
      // Before "/:ruleId" so "reorder" and "test" aren't read as ids.
      .post(
        "/:workspaceId/rules/reorder",
        requireWorkspaceRole("editor"),
        jsonBody(reorderRules),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const { ids } = c.req.valid("json");
          if (new Set(ids).size !== ids.length)
            return c.json({ error: "invalid_request" as const }, 400);
          const owned = await db
            .select({ id: payeeRules.id })
            .from(payeeRules)
            .where(and(eq(payeeRules.workspaceId, workspaceId), inArray(payeeRules.id, ids)));
          if (owned.length !== ids.length) return c.json(invalidReference, 400);
          // `ids` may be a subset: the listed rules take over each other's places.
          await db.transaction(async (tx) => {
            const current = await ruleIdsInOrder(tx, workspaceId);
            const listed = new Set(ids);
            const queue = [...ids];
            const merged = current.map((id) => (listed.has(id) ? (queue.shift() ?? id) : id));
            for (const [index, id] of merged.entries()) {
              await tx
                .update(payeeRules)
                .set({ sortOrder: index })
                .where(and(eq(payeeRules.workspaceId, workspaceId), eq(payeeRules.id, id)));
            }
          });
          return c.json({ rules: await ruleIdsInOrder(db, workspaceId) });
        },
      )
      .post(
        "/:workspaceId/rules/test",
        requireWorkspaceRole("viewer"),
        jsonBody(tryRules),
        async (c) => {
          const input = c.req.valid("json");
          const rules = await listRules(c.get("workspace").id);
          const engine: Rule[] = rules.map((r) => ({
            id: r.id,
            field: r.field,
            operator: r.operator,
            value: r.value,
            amount: r.amount,
            setPayeeId: r.setPayeeId,
            setTransferAccountId: r.setTransferAccountId,
            setCategoryId: r.setCategoryId,
          }));
          const outcome = applyRules(engine, {
            payee: input.payee ?? null,
            memo: input.memo ?? null,
            amount: input.amount,
          });
          const applied = outcome.appliedRuleIds.flatMap(
            (id) => rules.find((r) => r.id === id) ?? [],
          );
          return c.json({
            payeeId: outcome.payeeId,
            payeeName: applied.find((r) => r.setPayeeId === outcome.payeeId)?.setPayeeName ?? null,
            transferAccountId: outcome.transferAccountId,
            transferAccountName:
              applied.find((r) => r.setTransferAccountId === outcome.transferAccountId)
                ?.setTransferAccountName ?? null,
            categoryId: outcome.categoryId,
            categoryName:
              applied.find((r) => r.setCategoryId === outcome.categoryId)?.setCategoryName ?? null,
            categoryIcon:
              applied.find((r) => r.setCategoryId === outcome.categoryId)?.setCategoryIcon ?? null,
            appliedRuleIds: outcome.appliedRuleIds,
          });
        },
      )
      .patch(
        "/:workspaceId/rules/:ruleId",
        requireWorkspaceRole("editor"),
        jsonBody(updateRule),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const id = c.req.param("ruleId");
          const input = c.req.valid("json");
          const [existing] = uuid.safeParse(id).success ? await listRules(workspaceId, id) : [];
          if (!existing) return c.json(notFound, 404);
          if (input.setPayeeId && !(await ownPayee(workspaceId, input.setPayeeId)))
            return c.json(invalidReference, 400);
          if (input.setCategoryId && !(await ownCategory(workspaceId, input.setCategoryId)))
            return c.json(invalidReference, 400);
          if (
            input.setTransferAccountId &&
            !(await ownAccount(workspaceId, input.setTransferAccountId))
          )
            return c.json(invalidReference, 400);
          const payeeTouched =
            input.setPayeeId !== undefined ||
            input.setPayeeName !== undefined ||
            input.setTransferAccountId !== undefined;
          const categoryTouched = input.setCategoryId !== undefined;
          const keepsPayee = payeeTouched
            ? Boolean(input.setPayeeId || input.setPayeeName || input.setTransferAccountId)
            : existing.setPayeeId !== null || existing.setTransferAccountId !== null;
          const keepsCategory = categoryTouched
            ? input.setCategoryId !== null
            : existing.setCategoryId !== null;
          if (!keepsPayee && !keepsCategory) return c.json(noAction, 400);
          await db.transaction(async (tx) => {
            const setPayeeId = input.setPayeeName
              ? ((await payeeByName(tx, workspaceId, input.setPayeeName)) ?? null)
              : payeeTouched
                ? (input.setPayeeId ?? null)
                : undefined;
            await tx
              .update(payeeRules)
              .set({
                ...(input.field !== undefined && { field: input.field }),
                ...(input.operator !== undefined && { operator: input.operator }),
                ...(input.value !== undefined && { value: input.value }),
                ...(input.amount !== undefined && { amount: input.amount }),
                // The payee and the transfer share one action slot: setting one clears the other.
                ...(setPayeeId !== undefined && {
                  setPayeeId,
                  setTransferAccountId: input.setTransferAccountId ?? null,
                }),
                ...(categoryTouched && { setCategoryId: input.setCategoryId ?? null }),
              })
              .where(and(eq(payeeRules.workspaceId, workspaceId), eq(payeeRules.id, id)));
          });
          const [rule] = await listRules(workspaceId, id);
          return c.json(rule);
        },
      )
      .delete("/:workspaceId/rules/:ruleId", requireWorkspaceRole("editor"), async (c) => {
        const id = c.req.param("ruleId");
        if (!uuid.safeParse(id).success) return c.json(notFound, 404);
        const deleted = await db
          .delete(payeeRules)
          .where(and(eq(payeeRules.workspaceId, c.get("workspace").id), eq(payeeRules.id, id)))
          .returning({ id: payeeRules.id });
        if (deleted.length === 0) return c.json(notFound, 404);
        return c.body(null, 204);
      })
  );
}
