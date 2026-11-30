/**
 * `/api/workspaces`: workspaces, their members and invitations (docs/platform.md#workspaces).
 *
 * Roles: any member reads; only owners rename/delete the workspace and manage members and
 * invitations. Every workspace keeps at least one owner.
 */

import { MAX_WORKSPACE_NAME_LENGTH, normalizeWorkspaceName } from "@app-template/core";
import { and, asc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { INVITATION_TTL_DAYS, newInvitationToken } from "../auth/invitations.ts";
import type { authMiddleware, SessionEnv } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import { invitations, memberRole, users, workspaceMembers, workspaces } from "../db/schema.ts";
import { jsonBody } from "../lib/validate.ts";

const role = z.enum(memberRole.enumValues);
const name = z
  .string()
  .max(MAX_WORKSPACE_NAME_LENGTH * 2)
  .transform((value, ctx) => {
    const normalized = normalizeWorkspaceName(value);
    if (normalized === null) {
      ctx.addIssue({ code: "custom", message: "name must not be blank" });
      return z.NEVER;
    }
    return normalized;
  });

const createWorkspace = z.object({ name });
const renameWorkspace = z.object({ name });
const changeRole = z.object({ role });
const createInvitation = z.object({
  role: role.default("editor"),
  email: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.email().optional(),
  ),
});

export function workspaceRoutes({
  db,
  appUrl,
  mw: { requireSession, requireWorkspaceRole },
}: {
  db: Database;
  appUrl: string;
  mw: ReturnType<typeof authMiddleware>;
}) {
  const lastOwnerError = { error: "last_owner" as const };

  return (
    new Hono<SessionEnv>()
      .use("*", requireSession)
      .get("/", async (c) => {
        const rows = await db
          .select({
            id: workspaces.id,
            name: workspaces.name,
            role: workspaceMembers.role,
          })
          .from(workspaceMembers)
          .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
          .where(eq(workspaceMembers.userId, c.get("user").id))
          .orderBy(asc(workspaces.createdAt));
        return c.json(rows);
      })
      .post("/", jsonBody(createWorkspace), async (c) => {
        const input = c.req.valid("json");
        const userId = c.get("user").id;
        // One transaction: a workspace never exists without its owner.
        const workspace = await db.transaction(async (tx) => {
          const [created] = await tx
            .insert(workspaces)
            .values({ name: input.name })
            .returning({ id: workspaces.id, name: workspaces.name });
          if (!created) throw new Error("workspace insert returned no row");
          await tx
            .insert(workspaceMembers)
            .values({ workspaceId: created.id, userId, role: "owner" });
          return created;
        });
        return c.json({ ...workspace, role: "owner" as const }, 201);
      })
      .get("/:workspaceId", requireWorkspaceRole("viewer"), (c) =>
        c.json({ ...c.get("workspace"), role: c.get("role") }),
      )
      .patch(
        "/:workspaceId",
        requireWorkspaceRole("owner"),
        jsonBody(renameWorkspace),
        async (c) => {
          const workspace = c.get("workspace");
          const { name } = c.req.valid("json");
          await db.update(workspaces).set({ name }).where(eq(workspaces.id, workspace.id));
          return c.json({ ...workspace, name, role: c.get("role") });
        },
      )
      .delete("/:workspaceId", requireWorkspaceRole("owner"), async (c) => {
        await db.delete(workspaces).where(eq(workspaces.id, c.get("workspace").id));
        return c.body(null, 204);
      })

      // --- Members ---------------------------------------------------------------
      .get("/:workspaceId/members", requireWorkspaceRole("viewer"), async (c) => {
        const rows = await db
          .select({
            userId: users.id,
            name: users.name,
            email: users.email,
            role: workspaceMembers.role,
          })
          .from(workspaceMembers)
          .innerJoin(users, eq(users.id, workspaceMembers.userId))
          .where(eq(workspaceMembers.workspaceId, c.get("workspace").id))
          .orderBy(asc(workspaceMembers.createdAt));
        return c.json(rows);
      })
      .patch(
        "/:workspaceId/members/:userId",
        requireWorkspaceRole("owner"),
        jsonBody(changeRole),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const userId = c.req.param("userId");
          const next = c.req.valid("json").role;
          const result = await db.transaction(async (tx) => {
            // Serializes concurrent owner changes of one workspace.
            await tx.execute(sql`select 1 from workspaces where id = ${workspaceId} for update`);
            const [member] = await tx
              .select({ role: workspaceMembers.role })
              .from(workspaceMembers)
              .where(
                and(
                  eq(workspaceMembers.workspaceId, workspaceId),
                  eq(workspaceMembers.userId, userId),
                ),
              );
            if (!member) return "not_found" as const;
            if (
              member.role === "owner" &&
              next !== "owner" &&
              (await ownerCount(tx, workspaceId)) <= 1
            ) {
              return "last_owner" as const;
            }
            await tx
              .update(workspaceMembers)
              .set({ role: next })
              .where(
                and(
                  eq(workspaceMembers.workspaceId, workspaceId),
                  eq(workspaceMembers.userId, userId),
                ),
              );
            return "ok" as const;
          });
          if (result === "not_found") return c.json({ error: "not_found" as const }, 404);
          if (result === "last_owner") return c.json(lastOwnerError, 409);
          return c.json({ userId, role: next });
        },
      )
      // Owners remove anyone; everyone may remove themselves (leave the workspace).
      .delete("/:workspaceId/members/:userId", requireWorkspaceRole("viewer"), async (c) => {
        const workspaceId = c.get("workspace").id;
        const userId = c.req.param("userId");
        if (userId !== c.get("user").id && c.get("role") !== "owner") {
          return c.json({ error: "forbidden" as const }, 403);
        }
        const result = await db.transaction(async (tx) => {
          await tx.execute(sql`select 1 from workspaces where id = ${workspaceId} for update`);
          const [member] = await tx
            .select({ role: workspaceMembers.role })
            .from(workspaceMembers)
            .where(
              and(
                eq(workspaceMembers.workspaceId, workspaceId),
                eq(workspaceMembers.userId, userId),
              ),
            );
          if (!member) return "not_found" as const;
          if (member.role === "owner" && (await ownerCount(tx, workspaceId)) <= 1) {
            return "last_owner" as const;
          }
          await tx
            .delete(workspaceMembers)
            .where(
              and(
                eq(workspaceMembers.workspaceId, workspaceId),
                eq(workspaceMembers.userId, userId),
              ),
            );
          return "ok" as const;
        });
        if (result === "not_found") return c.json({ error: "not_found" as const }, 404);
        if (result === "last_owner") return c.json(lastOwnerError, 409);
        return c.body(null, 204);
      })

      // --- Invitations (owner only) ----------------------------------------------
      .get("/:workspaceId/invitations", requireWorkspaceRole("owner"), async (c) => {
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
              eq(invitations.workspaceId, c.get("workspace").id),
              sql`${invitations.acceptedAt} is null and ${invitations.expiresAt} > now()`,
            ),
          )
          .orderBy(asc(invitations.createdAt));
        return c.json(rows);
      })
      .post(
        "/:workspaceId/invitations",
        requireWorkspaceRole("owner"),
        jsonBody(createInvitation),
        async (c) => {
          const input = c.req.valid("json");
          const { token, tokenHash } = newInvitationToken();
          const expiresAt = new Date(Date.now() + INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000);
          const [created] = await db
            .insert(invitations)
            .values({
              workspaceId: c.get("workspace").id,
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
        "/:workspaceId/invitations/:invitationId",
        requireWorkspaceRole("owner"),
        async (c) => {
          const invitationId = c.req.param("invitationId");
          if (!/^[0-9a-f-]{36}$/i.test(invitationId))
            return c.json({ error: "not_found" as const }, 404);
          const deleted = await db
            .delete(invitations)
            .where(
              and(
                eq(invitations.id, invitationId),
                eq(invitations.workspaceId, c.get("workspace").id),
              ),
            )
            .returning({ id: invitations.id });
          if (deleted.length === 0) return c.json({ error: "not_found" as const }, 404);
          return c.body(null, 204);
        },
      )
  );
}

async function ownerCount(tx: Pick<Database, "select">, workspaceId: string) {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.role, "owner")));
  return row?.n ?? 0;
}
