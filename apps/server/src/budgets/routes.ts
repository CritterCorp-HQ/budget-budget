/**
 * `/api/budgets`: budgets, their members and invitations (docs/domain/data-model.md#users-and-sharing).
 *
 * Roles: any member reads; only owners rename/delete the budget and manage members and
 * invitations. Every budget keeps at least one owner.
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { INVITATION_TTL_DAYS, newInvitationToken } from "../auth/invitations.ts";
import type { authMiddleware, SessionEnv } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import {
  budgetMembers,
  budgets,
  categories,
  invitations,
  memberRole,
  users,
} from "../db/schema.ts";
import { jsonBody } from "../lib/validate.ts";

const role = z.enum(memberRole.enumValues);
const name = z.string().trim().min(1).max(100);

const createBudget = z.object({
  name,
  currency: z
    .string()
    .regex(/^[A-Za-z]{3}$/)
    .transform((c) => c.toUpperCase())
    .default("EUR"),
});
const renameBudget = z.object({ name });
const changeRole = z.object({ role });
const createInvitation = z.object({
  role: role.default("editor"),
  email: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.email().optional(),
  ),
});

export const INCOME_CATEGORY_NAME = "Ready to Assign";

export function budgetRoutes({
  db,
  appUrl,
  mw: { requireAccess, noToken, requireBudgetRole },
}: {
  db: Database;
  appUrl: string;
  mw: ReturnType<typeof authMiddleware>;
}) {
  const lastOwnerError = { error: "last_owner" as const };

  return (
    new Hono<SessionEnv>()
      // API tokens (ADR 0027) may read budgets, only those they list. Creating, renaming,
      // deleting and sharing are for the signed-in user: every route but the two reads has `noToken`.
      .use("*", requireAccess)
      .get("/", async (c) => {
        const tokenBudgets = c.get("apiToken")?.budgetIds;
        const rows = await db
          .select({
            id: budgets.id,
            name: budgets.name,
            currency: budgets.currency,
            role: budgetMembers.role,
          })
          .from(budgetMembers)
          .innerJoin(budgets, eq(budgets.id, budgetMembers.budgetId))
          .where(
            and(
              eq(budgetMembers.userId, c.get("user").id),
              tokenBudgets
                ? tokenBudgets.length > 0
                  ? inArray(budgets.id, tokenBudgets)
                  : sql`false`
                : undefined,
            ),
          )
          .orderBy(asc(budgets.createdAt));
        return c.json(rows);
      })
      .get("/:budgetId", requireBudgetRole("viewer"), (c) =>
        c.json({ ...c.get("budget"), role: c.get("role") }),
      )
      .post("/", noToken, jsonBody(createBudget), async (c) => {
        const input = c.req.valid("json");
        const userId = c.get("user").id;
        // One transaction: a budget never exists without its owner and its income category.
        const budget = await db.transaction(async (tx) => {
          const [created] = await tx
            .insert(budgets)
            .values({ name: input.name, currency: input.currency })
            .returning({ id: budgets.id, name: budgets.name, currency: budgets.currency });
          if (!created) throw new Error("budget insert returned no row");
          await tx.insert(budgetMembers).values({ budgetId: created.id, userId, role: "owner" });
          await tx
            .insert(categories)
            .values({ budgetId: created.id, kind: "income", name: INCOME_CATEGORY_NAME });
          return created;
        });
        return c.json({ ...budget, role: "owner" as const }, 201);
      })
      .patch(
        "/:budgetId",
        noToken,
        requireBudgetRole("owner"),
        jsonBody(renameBudget),
        async (c) => {
          const budget = c.get("budget");
          const { name } = c.req.valid("json");
          await db.update(budgets).set({ name }).where(eq(budgets.id, budget.id));
          return c.json({ ...budget, name, role: c.get("role") });
        },
      )
      .delete("/:budgetId", noToken, requireBudgetRole("owner"), async (c) => {
        await db.delete(budgets).where(eq(budgets.id, c.get("budget").id));
        return c.body(null, 204);
      })

      // --- Members ---------------------------------------------------------------
      .get("/:budgetId/members", noToken, requireBudgetRole("viewer"), async (c) => {
        const rows = await db
          .select({
            userId: users.id,
            name: users.name,
            email: users.email,
            role: budgetMembers.role,
          })
          .from(budgetMembers)
          .innerJoin(users, eq(users.id, budgetMembers.userId))
          .where(eq(budgetMembers.budgetId, c.get("budget").id))
          .orderBy(asc(budgetMembers.createdAt));
        return c.json(rows);
      })
      .patch(
        "/:budgetId/members/:userId",
        noToken,
        requireBudgetRole("owner"),
        jsonBody(changeRole),
        async (c) => {
          const budgetId = c.get("budget").id;
          const userId = c.req.param("userId");
          const next = c.req.valid("json").role;
          const result = await db.transaction(async (tx) => {
            // Serializes concurrent owner changes of one budget.
            await tx.execute(sql`select 1 from budgets where id = ${budgetId} for update`);
            const [member] = await tx
              .select({ role: budgetMembers.role })
              .from(budgetMembers)
              .where(and(eq(budgetMembers.budgetId, budgetId), eq(budgetMembers.userId, userId)));
            if (!member) return "not_found" as const;
            if (
              member.role === "owner" &&
              next !== "owner" &&
              (await ownerCount(tx, budgetId)) <= 1
            ) {
              return "last_owner" as const;
            }
            await tx
              .update(budgetMembers)
              .set({ role: next })
              .where(and(eq(budgetMembers.budgetId, budgetId), eq(budgetMembers.userId, userId)));
            return "ok" as const;
          });
          if (result === "not_found") return c.json({ error: "not_found" as const }, 404);
          if (result === "last_owner") return c.json(lastOwnerError, 409);
          return c.json({ userId, role: next });
        },
      )
      // Owners remove anyone; everyone may remove themselves (leave the budget).
      .delete("/:budgetId/members/:userId", noToken, requireBudgetRole("viewer"), async (c) => {
        const budgetId = c.get("budget").id;
        const userId = c.req.param("userId");
        if (userId !== c.get("user").id && c.get("role") !== "owner") {
          return c.json({ error: "forbidden" as const }, 403);
        }
        const result = await db.transaction(async (tx) => {
          await tx.execute(sql`select 1 from budgets where id = ${budgetId} for update`);
          const [member] = await tx
            .select({ role: budgetMembers.role })
            .from(budgetMembers)
            .where(and(eq(budgetMembers.budgetId, budgetId), eq(budgetMembers.userId, userId)));
          if (!member) return "not_found" as const;
          if (member.role === "owner" && (await ownerCount(tx, budgetId)) <= 1) {
            return "last_owner" as const;
          }
          await tx
            .delete(budgetMembers)
            .where(and(eq(budgetMembers.budgetId, budgetId), eq(budgetMembers.userId, userId)));
          return "ok" as const;
        });
        if (result === "not_found") return c.json({ error: "not_found" as const }, 404);
        if (result === "last_owner") return c.json(lastOwnerError, 409);
        return c.body(null, 204);
      })

      // --- Invitations (owner only) ----------------------------------------------
      .get("/:budgetId/invitations", noToken, requireBudgetRole("owner"), async (c) => {
        const rows = await db
          .select({
            id: invitations.id,
            role: invitations.role,
            email: invitations.email,
            expiresAt: invitations.expiresAt,
            createdAt: invitations.createdAt,
          })
          .from(invitations)
          .where(
            and(
              eq(invitations.budgetId, c.get("budget").id),
              sql`${invitations.acceptedAt} is null and ${invitations.expiresAt} > now()`,
            ),
          )
          .orderBy(asc(invitations.createdAt));
        return c.json(rows);
      })
      .post(
        "/:budgetId/invitations",
        noToken,
        requireBudgetRole("owner"),
        jsonBody(createInvitation),
        async (c) => {
          const input = c.req.valid("json");
          const { token, tokenHash } = newInvitationToken();
          const expiresAt = new Date(Date.now() + INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000);
          const [created] = await db
            .insert(invitations)
            .values({
              budgetId: c.get("budget").id,
              role: input.role,
              email: input.email ?? null,
              tokenHash,
              createdBy: c.get("user").id,
              expiresAt,
            })
            .returning({ id: invitations.id });
          if (!created) throw new Error("invitation insert returned no row");
          // The token is only ever shown here; afterwards just its hash exists.
          const url = `${appUrl.replace(/\/$/, "")}/invite/${token}`;
          return c.json(
            { id: created.id, role: input.role, email: input.email ?? null, expiresAt, url },
            201,
          );
        },
      )
      .delete(
        "/:budgetId/invitations/:invitationId",
        noToken,
        requireBudgetRole("owner"),
        async (c) => {
          const invitationId = c.req.param("invitationId");
          if (!/^[0-9a-f-]{36}$/i.test(invitationId))
            return c.json({ error: "not_found" as const }, 404);
          const deleted = await db
            .delete(invitations)
            .where(
              and(eq(invitations.id, invitationId), eq(invitations.budgetId, c.get("budget").id)),
            )
            .returning({ id: invitations.id });
          if (deleted.length === 0) return c.json({ error: "not_found" as const }, 404);
          return c.body(null, 204);
        },
      )
  );
}

async function ownerCount(tx: Pick<Database, "select">, budgetId: string) {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(budgetMembers)
    .where(and(eq(budgetMembers.budgetId, budgetId), eq(budgetMembers.role, "owner")));
  return row?.n ?? 0;
}
