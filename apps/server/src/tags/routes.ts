/**
 * `/api/workspaces/:workspaceId/tags` and a transaction's tags
 * (docs/domain/data-model.md#tags). Viewers read, editors write.
 *
 * Tags have no effect on anything: setting them does not approve a transaction and needs no
 * unlock of a reconciled one, which is why they have their own endpoint instead of going through
 * the transaction update. Every id from a request is looked up *within the budget*.
 */
import { randomTagColor, TAG_COLOR_PATTERN, TAG_NAME_MAX_LENGTH } from "@budget-budget/core";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { authMiddleware, SessionEnv } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import { accounts, tags, transactions, transactionTags } from "../db/schema.ts";
import { jsonBody } from "../lib/validate.ts";
import { loadTransactionTags } from "./load.ts";

const MAX_TAGS_PER_TRANSACTION = 50;

const name = z.string().trim().min(1).max(TAG_NAME_MAX_LENGTH);
const color = z.string().trim().toLowerCase().regex(TAG_COLOR_PATTERN);

const createTag = z.object({ name, color: color.optional() });
const updateTag = z
  .object({ name: name.optional(), color: color.optional() })
  .refine((t) => t.name !== undefined || t.color !== undefined, "nothing to change");
const setTags = z.object({ tagIds: z.array(z.uuid()).max(MAX_TAGS_PER_TRANSACTION) });

/** Whether a failed write hit a unique index (PGlite and node-postgres, wrapped or not). */
function isUniqueViolation(error: unknown) {
  const code = (e: unknown) => (e as { code?: unknown } | null | undefined)?.code;
  return code(error) === "23505" || code((error as { cause?: unknown } | null)?.cause) === "23505";
}

export function tagRoutes({
  db,
  mw: { requireAccess, requireWorkspaceRole },
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
}) {
  const notFound = { error: "not_found" as const };
  const nameTaken = { error: "name_taken" as const };
  const uuid = z.uuid();

  /** The budget's tags, alphabetical, each with the number of transactions that carry it. */
  async function listTags(workspaceId: string, tagId?: string) {
    return db
      .select({
        id: tags.id,
        name: tags.name,
        color: tags.color,
        count: sql<number>`(select count(*)::int from ${transactionTags} where ${transactionTags.tagId} = ${tags.id})`,
      })
      .from(tags)
      .where(and(eq(tags.workspaceId, workspaceId), tagId ? eq(tags.id, tagId) : undefined))
      .orderBy(asc(sql`lower(${tags.name})`), asc(tags.id));
  }

  const nameInUse = async (workspaceId: string, tagName: string, exceptId?: string) => {
    const [row] = await db
      .select({ id: tags.id })
      .from(tags)
      .where(
        and(
          eq(tags.workspaceId, workspaceId),
          sql`lower(${tags.name}) = lower(${tagName})`,
          exceptId ? ne(tags.id, exceptId) : undefined,
        ),
      );
    return row !== undefined;
  };

  return new Hono<SessionEnv>()
    .use("*", requireAccess)
    .get("/:workspaceId/tags", requireWorkspaceRole("viewer"), async (c) =>
      c.json({ tags: await listTags(c.get("workspace").id) }),
    )
    .post("/:workspaceId/tags", requireWorkspaceRole("editor"), jsonBody(createTag), async (c) => {
      const workspaceId = c.get("workspace").id;
      const input = c.req.valid("json");
      const [created] = await db
        .insert(tags)
        .values({ workspaceId, name: input.name, color: input.color ?? randomTagColor() })
        .onConflictDoNothing()
        .returning({ id: tags.id });
      if (!created) return c.json(nameTaken, 409);
      const [tag] = await listTags(workspaceId, created.id);
      return c.json(tag, 201);
    })
    .patch(
      "/:workspaceId/tags/:tagId",
      requireWorkspaceRole("editor"),
      jsonBody(updateTag),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const tagId = c.req.param("tagId");
        const input = c.req.valid("json");
        if (!uuid.safeParse(tagId).success) return c.json(notFound, 404);
        const [existing] = await listTags(workspaceId, tagId);
        if (!existing) return c.json(notFound, 404);
        if (input.name !== undefined && (await nameInUse(workspaceId, input.name, tagId))) {
          return c.json(nameTaken, 409);
        }
        try {
          await db
            .update(tags)
            .set({
              ...(input.name !== undefined && { name: input.name }),
              ...(input.color !== undefined && { color: input.color }),
            })
            .where(and(eq(tags.workspaceId, workspaceId), eq(tags.id, tagId)));
        } catch (error) {
          // Lost a race with a concurrent rename to the same name.
          if (isUniqueViolation(error)) return c.json(nameTaken, 409);
          throw error;
        }
        const [tag] = await listTags(workspaceId, tagId);
        return c.json(tag);
      },
    )
    .delete("/:workspaceId/tags/:tagId", requireWorkspaceRole("editor"), async (c) => {
      const tagId = c.req.param("tagId");
      if (!uuid.safeParse(tagId).success) return c.json(notFound, 404);
      // The links go with it (cascade).
      const deleted = await db
        .delete(tags)
        .where(and(eq(tags.workspaceId, c.get("workspace").id), eq(tags.id, tagId)))
        .returning({ id: tags.id });
      if (deleted.length === 0) return c.json(notFound, 404);
      return c.body(null, 204);
    })
    .put(
      "/:workspaceId/transactions/:transactionId/tags",
      requireWorkspaceRole("editor"),
      jsonBody(setTags),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const transactionId = c.req.param("transactionId");
        const tagIds = [...new Set(c.req.valid("json").tagIds)];
        if (!uuid.safeParse(transactionId).success) return c.json(notFound, 404);
        const result = await db.transaction(async (tx) => {
          const [existing] = await tx
            .select({ id: transactions.id })
            .from(transactions)
            .innerJoin(accounts, eq(accounts.id, transactions.accountId))
            .where(and(eq(accounts.workspaceId, workspaceId), eq(transactions.id, transactionId)));
          if (!existing) return { failure: notFound, status: 404 as const };
          if (tagIds.length > 0) {
            const own = await tx
              .select({ id: tags.id })
              .from(tags)
              .where(and(eq(tags.workspaceId, workspaceId), inArray(tags.id, tagIds)));
            if (own.length !== tagIds.length) {
              return {
                failure: { error: "invalid_reference" as const, field: "tagIds" as const },
                status: 400 as const,
              };
            }
          }
          // Only the transaction_tags rows change: no approval, no unlock, no updated_at.
          await tx.delete(transactionTags).where(eq(transactionTags.transactionId, transactionId));
          if (tagIds.length > 0) {
            await tx
              .insert(transactionTags)
              .values(tagIds.map((tagId) => ({ transactionId, tagId })))
              // A concurrent request for the same transaction may have added a link meanwhile.
              .onConflictDoNothing();
          }
          return {
            tags: (await loadTransactionTags(tx, [transactionId])).get(transactionId) ?? [],
          };
        });
        if ("failure" in result) return c.json(result.failure, result.status);
        return c.json({ tags: result.tags });
      },
    );
}
