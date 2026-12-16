/**
 * Authorization building blocks for API routes.
 *
 * - {@link requireSession}: 401 unless the request carries a valid session cookie of an enabled
 *   account within the maximum session age (ADR 0024); sets `user` and `sessionId`. The account's
 *   state is read from the database on every request, so disabling takes effect immediately.
 * - {@link requireAccess}: like `requireSession`, but also accepts a personal API token
 *   (`Authorization: Bearer bb_…`, ADR 0027). Only budget routes use it; everything else stays
 *   cookie-only, and a bearer header never falls back to the cookie. A `read` token is refused
 *   on anything but GET/HEAD, and `requireWorkspaceRole` limits a token to its workspaces.
 * - {@link requireInstanceOwner}: additionally 403 unless the user owns the installation.
 * - {@link requireWorkspaceRole}: for routes under `/workspaces/:workspaceId/...`. Resolves the budget from
 *   the route, checks the user's `workspace_members.role` against a minimum (`viewer` < `editor` <
 *   `owner`) and sets `budget` and `role`. A budget the user is no member of answers **404**, the
 *   same as one that doesn't exist, so ids can't be probed; a member with too low a role gets 403.
 *
 * Every route that touches budget data must go through `requireWorkspaceRole`:
 *
 * ```ts
 * new Hono<AuthEnv>()
 *   .get("/:workspaceId/accounts", requireWorkspaceRole("viewer"), (c) => { c.get("workspace").id … })
 *   .post("/:workspaceId/accounts", requireWorkspaceRole("editor"), …)
 * ```
 *
 * and scope all queries by `c.get("workspace").id`.
 */
import { and, eq } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import type { Database } from "../db/client.ts";
import { workspaceMembers, workspaces } from "../db/schema.ts";
import { type ApiTokenContext, resolveApiToken } from "./api-tokens.ts";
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
  Variables: { user: SessionUser; sessionId: string; apiToken?: ApiTokenContext };
}

export interface BudgetEnv {
  Variables: { budget: { id: string; name: string; currency: string }; role: MemberRole };
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function authMiddleware({ auth, db }: { auth: Auth; db: Database }) {
  /** The token of an `Authorization: Bearer …` header; `null` if there is no such header. */
  const bearerOf = (headers: Headers) => {
    const header = headers.get("authorization");
    return header === null ? null : (/^Bearer\s+(\S+)\s*$/i.exec(header)?.[1] ?? "");
  };

  const requireSession = createMiddleware<SessionEnv>(async (c, next) => {
    // Cookie-only: a token must not reach account, admin or auth routes, and a request that
    // brings one is not silently treated as the cookie's user either.
    if (c.req.raw.headers.has("authorization")) {
      return c.json({ error: "token_not_allowed" as const }, 403);
    }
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

  const requireAccess = createMiddleware<SessionEnv>(async (c, next) => {
    const bearer = bearerOf(c.req.raw.headers);
    if (bearer === null) return requireSession(c, next);
    const resolved = bearer ? await resolveApiToken(db, bearer) : null;
    if (!resolved) return c.json({ error: "unauthorized" as const }, 401);
    if (resolved.token.scope === "read" && !["GET", "HEAD"].includes(c.req.method)) {
      return c.json({ error: "insufficient_scope" as const }, 403);
    }
    c.set("user", resolved.user);
    c.set("apiToken", resolved.token);
    await next();
  });

  /** After {@link requireAccess}: for routes that only the signed-in user may use, never a token. */
  const noToken = createMiddleware<SessionEnv>(async (c, next) => {
    if (c.get("apiToken")) return c.json({ error: "token_not_allowed" as const }, 403);
    await next();
  });

  const requireInstanceOwner = createMiddleware<SessionEnv>(async (c, next) => {
    if (c.get("user").instanceRole !== "owner") {
      return c.json({ error: "forbidden" as const }, 403);
    }
    await next();
  });

  /** Use after {@link requireSession} or {@link requireAccess}. */
  function requireWorkspaceRole(minimum: MemberRole, param = "workspaceId") {
    return createMiddleware<SessionEnv & BudgetEnv>(async (c, next) => {
      const workspaceId = c.req.param(param);
      if (!workspaceId || !uuid.test(workspaceId)) return c.json({ error: "not_found" as const }, 404);
      // A token reaches only the workspaces it lists; others answer 404 like strangers' workspaces.
      const token = c.get("apiToken");
      if (token && !token.workspaceIds.includes(workspaceId)) {
        return c.json({ error: "not_found" as const }, 404);
      }
      const [row] = await db
        .select({
          id: workspaces.id,
          name: workspaces.name,
          currency: workspaces.currency,
          role: workspaceMembers.role,
        })
        .from(workspaceMembers)
        .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
        .where(
          and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, c.get("user").id)),
        );
      if (!row) return c.json({ error: "not_found" as const }, 404);
      if (!hasRole(row.role, minimum)) return c.json({ error: "forbidden" as const }, 403);
      c.set("budget", { id: row.id, name: row.name, currency: row.currency });
      c.set("role", row.role);
      await next();
    });
  }

  return { requireSession, requireAccess, noToken, requireInstanceOwner, requireWorkspaceRole };
}
