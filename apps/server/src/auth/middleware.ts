/**
 * Authorization building blocks for API routes.
 *
 * - {@link requireSession}: 401 unless the request carries a valid session cookie of an enabled
 *   account within the maximum session age (ADR 0024); sets `user` and `sessionId`. The account's
 *   state is read from the database on every request, so disabling takes effect immediately.
 * - {@link requireInstanceOwner}: additionally 403 unless the user owns the installation.
 * - {@link requireWorkspaceRole}: for routes under `/workspaces/:workspaceId/...`. Resolves the workspace from
 *   the route, checks the user's `workspace_members.role` against a minimum (`viewer` < `editor` <
 *   `owner`) and sets `workspace` and `role`. A workspace the user is no member of answers **404**, the
 *   same as one that doesn't exist, so ids can't be probed; a member with too low a role gets 403.
 *
 * Every route that touches workspace data must go through `requireWorkspaceRole`:
 *
 * ```ts
 * new Hono<AuthEnv>()
 *   .get("/:workspaceId/items", requireWorkspaceRole("viewer"), (c) => { c.get("workspace").id … })
 *   .post("/:workspaceId/items", requireWorkspaceRole("editor"), …)
 * ```
 *
 * and scope all queries by `c.get("workspace").id`.
 */
import { and, eq } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import type { Database } from "../db/client.ts";
import { workspaceMembers, workspaces } from "../db/schema.ts";
import type { Auth } from "./auth.ts";
import { discardIfDead } from "./sessions.ts";

export type MemberRole = "owner" | "editor" | "viewer";
export type InstanceRole = "owner" | "member";

const rank: Record<MemberRole, number> = { viewer: 0, editor: 1, owner: 2 };

/** Whether `role` is at least `minimum`. */
export const hasRole = (role: MemberRole, minimum: MemberRole) => rank[role] >= rank[minimum];

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  instanceRole: InstanceRole;
  /** Whether the user has to pass a second factor when signing in (ADR 0021). */
  twoFactorEnabled: boolean;
}

export interface SessionEnv {
  /** `sessionId` is the opaque id of the session row (not the token). */
  Variables: { user: SessionUser; sessionId: string };
}

export interface WorkspaceEnv {
  Variables: { workspace: { id: string; name: string }; role: MemberRole };
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function authMiddleware({ auth, db }: { auth: Auth; db: Database }) {
  const requireSession = createMiddleware<SessionEnv>(async (c, next) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) return c.json({ error: "unauthorized" as const }, 401);
    // Never trust anything cached: the account's state comes from the database on every request.
    if (await discardIfDead(db, session)) return c.json({ error: "unauthorized" as const }, 401);
    const { id, name, email } = session.user;
    const instanceRole = (session.user as { instanceRole?: string }).instanceRole;
    c.set("sessionId", session.session.id);
    c.set("user", {
      id,
      name,
      email,
      instanceRole: instanceRole === "owner" ? "owner" : "member",
      twoFactorEnabled: session.user.twoFactorEnabled === true,
    });
    await next();
  });

  const requireInstanceOwner = createMiddleware<SessionEnv>(async (c, next) => {
    if (c.get("user").instanceRole !== "owner") {
      return c.json({ error: "forbidden" as const }, 403);
    }
    await next();
  });

  /** Use after {@link requireSession}. */
  function requireWorkspaceRole(minimum: MemberRole, param = "workspaceId") {
    return createMiddleware<SessionEnv & WorkspaceEnv>(async (c, next) => {
      const workspaceId = c.req.param(param);
      if (!workspaceId || !uuid.test(workspaceId))
        return c.json({ error: "not_found" as const }, 404);
      const [row] = await db
        .select({
          id: workspaces.id,
          name: workspaces.name,
          role: workspaceMembers.role,
        })
        .from(workspaceMembers)
        .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.userId, c.get("user").id),
          ),
        );
      if (!row) return c.json({ error: "not_found" as const }, 404);
      if (!hasRole(row.role, minimum)) return c.json({ error: "forbidden" as const }, 403);
      c.set("workspace", { id: row.id, name: row.name });
      c.set("role", row.role);
      await next();
    });
  }

  return { requireSession, requireInstanceOwner, requireWorkspaceRole };
}
