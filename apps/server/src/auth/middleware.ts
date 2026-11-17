/**
 * Authorization building blocks for API routes.
 *
 * - {@link requireSession}: 401 unless the request carries a valid session cookie; sets `user`.
 * - {@link requireInstanceOwner}: additionally 403 unless the user owns the installation.
 * - {@link requireBudgetRole}: for routes under `/budgets/:budgetId/...`. Resolves the budget from
 *   the route, checks the user's `budget_members.role` against a minimum (`viewer` < `editor` <
 *   `owner`) and sets `budget` and `role`. A budget the user is no member of answers **404**, the
 *   same as one that doesn't exist, so ids can't be probed; a member with too low a role gets 403.
 *
 * Every route that touches budget data must go through `requireBudgetRole`:
 *
 * ```ts
 * new Hono<AuthEnv>()
 *   .get("/:budgetId/accounts", requireBudgetRole("viewer"), (c) => { c.get("budget").id … })
 *   .post("/:budgetId/accounts", requireBudgetRole("editor"), …)
 * ```
 *
 * and scope all queries by `c.get("budget").id`.
 */
import { and, eq } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import type { Database } from "../db/client.ts";
import { budgetMembers, budgets } from "../db/schema.ts";
import type { Auth } from "./auth.ts";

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
  Variables: { user: SessionUser };
}

export interface BudgetEnv {
  Variables: { budget: { id: string; name: string; currency: string }; role: MemberRole };
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function authMiddleware({ auth, db }: { auth: Auth; db: Database }) {
  const requireSession = createMiddleware<SessionEnv>(async (c, next) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) return c.json({ error: "unauthorized" as const }, 401);
    const { id, name, email } = session.user;
    const instanceRole = (session.user as { instanceRole?: string }).instanceRole;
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
  function requireBudgetRole(minimum: MemberRole, param = "budgetId") {
    return createMiddleware<SessionEnv & BudgetEnv>(async (c, next) => {
      const budgetId = c.req.param(param);
      if (!budgetId || !uuid.test(budgetId)) return c.json({ error: "not_found" as const }, 404);
      const [row] = await db
        .select({
          id: budgets.id,
          name: budgets.name,
          currency: budgets.currency,
          role: budgetMembers.role,
        })
        .from(budgetMembers)
        .innerJoin(budgets, eq(budgets.id, budgetMembers.budgetId))
        .where(
          and(eq(budgetMembers.budgetId, budgetId), eq(budgetMembers.userId, c.get("user").id)),
        );
      if (!row) return c.json({ error: "not_found" as const }, 404);
      if (!hasRole(row.role, minimum)) return c.json({ error: "forbidden" as const }, 403);
      c.set("budget", { id: row.id, name: row.name, currency: row.currency });
      c.set("role", row.role);
      await next();
    });
  }

  return { requireSession, requireInstanceOwner, requireBudgetRole };
}
