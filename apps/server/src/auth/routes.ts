/**
 * Routes for session management (`/api/account/sessions`, every signed-in user, own sessions only)
 * and for user management (`/api/admin/users`, instance owner only). See ADR 0024.
 */
import { Hono } from "hono";
import { z } from "zod";
import type { Database } from "../db/client.ts";
import { jsonBody, queryParams } from "../lib/validate.ts";
import { createApiToken, listApiTokens, revokeApiToken } from "./api-tokens.ts";
import type { authMiddleware, SessionEnv } from "./middleware.ts";
import { listSessions, revokeOtherSessions, revokeSession } from "./sessions.ts";
import { deleteUser, disableUser, enableUser, listUsers } from "./user-admin.ts";

const deleteQuery = z.object({ deleteOwnWorkspaces: z.enum(["true", "false"]).optional() });

/** Everything is scoped to `c.get("user")`: there is no user id in the URL. */
export function sessionRoutes({
  db,
  requireSession,
}: {
  db: Database;
  requireSession: ReturnType<typeof authMiddleware>["requireSession"];
}) {
  return new Hono<SessionEnv>()
    .use("*", requireSession)
    .get("/", async (c) => c.json(await listSessions(db, c.get("user").id, c.get("sessionId"))))
    .post("/revoke-others", async (c) => {
      const revoked = await revokeOtherSessions(db, c.get("user").id, c.get("sessionId"));
      return c.json({ revoked });
    })
    .delete("/:id", async (c) => {
      // Matched on id *and* user in one statement: another user's session id answers 404.
      const done = await revokeSession(db, c.get("user").id, c.req.param("id"));
      if (!done) return c.json({ error: "not_found" as const }, 404);
      return c.body(null, 204);
    });
}

const createToken = z.object({
  name: z.string().trim().min(1).max(100),
  scope: z.enum(["read", "write"]).default("read"),
  workspaceIds: z.array(z.uuid()).min(1).max(100),
  /** Days until the token expires; omitted = never. */
  expiresInDays: z.number().int().min(1).max(3650).optional(),
});

/**
 * The user's personal API tokens (`/api/account/tokens`, ADR 0027). Cookie-only: a token cannot
 * list, create or revoke tokens. Everything is scoped to `c.get("user")`.
 */
export function apiTokenRoutes({
  db,
  requireSession,
}: {
  db: Database;
  requireSession: ReturnType<typeof authMiddleware>["requireSession"];
}) {
  return new Hono<SessionEnv>()
    .use("*", requireSession)
    .get("/", async (c) => c.json(await listApiTokens(db, c.get("user").id)))
    .post("/", jsonBody(createToken), async (c) => {
      const input = c.req.valid("json");
      const expiresAt = input.expiresInDays
        ? new Date(Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000)
        : null;
      const result = await createApiToken(db, c.get("user").id, {
        name: input.name,
        scope: input.scope,
        workspaceIds: input.workspaceIds,
        expiresAt,
      });
      // Same answer for a workspace that doesn't exist and one the user isn't a member of.
      if (result.status === "not_a_member") return c.json({ error: "not_found" as const }, 404);
      // The plain token is in this response only; it can't be shown again.
      return c.json({ token: result.token, ...result.summary }, 201);
    })
    .delete("/:id", async (c) => {
      const done = await revokeApiToken(db, c.get("user").id, c.req.param("id"));
      if (!done) return c.json({ error: "not_found" as const }, 404);
      return c.body(null, 204);
    });
}

/** Mount after `requireSession` and `requireInstanceOwner`. */
export function userAdminRoutes({ db }: { db: Database }) {
  return (
    new Hono<SessionEnv>()
      .get("/", async (c) => c.json(await listUsers(db)))
      .post("/:id/disable", async (c) => {
        const result = await disableUser(db, c.req.param("id"));
        if (result === "not_found") return c.json({ error: "not_found" as const }, 404);
        if (result === "instance_owner") return c.json({ error: "instance_owner" as const }, 409);
        return c.body(null, 204);
      })
      .post("/:id/enable", async (c) => {
        const result = await enableUser(db, c.req.param("id"));
        if (result === "not_found") return c.json({ error: "not_found" as const }, 404);
        return c.body(null, 204);
      })
      // `?deleteOwnWorkspaces=true` confirms that workspaces only this user belongs to are deleted too.
      .delete("/:id", queryParams(deleteQuery), async (c) => {
        const result = await deleteUser(db, c.req.param("id"), {
          deleteOwnWorkspaces: c.req.valid("query").deleteOwnWorkspaces === "true",
        });
        switch (result.status) {
          case "ok":
            return c.json({ deletedWorkspaces: result.deletedWorkspaces });
          case "not_found":
            return c.json({ error: "not_found" as const }, 404);
          case "instance_owner":
            return c.json({ error: "instance_owner" as const }, 409);
          case "owns_shared_workspaces":
            return c.json(
              { error: "owns_shared_workspaces" as const, workspaces: result.workspaces },
              409,
            );
          case "owns_workspaces":
            return c.json(
              { error: "owns_workspaces" as const, workspaces: result.workspaces },
              409,
            );
        }
      })
  );
}
