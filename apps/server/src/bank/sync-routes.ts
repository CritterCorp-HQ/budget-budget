/**
 * `/api/workspaces/:workspaceId/bank/connections/:connectionId/{sync,runs}`: "Sync now" and the
 * import history of a connection (docs/integrations/enable-banking.md#sync).
 */

import { and, desc, eq } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { z } from "zod";
import type { authMiddleware, SessionEnv } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import { bankConnections, importRuns } from "../db/schema.ts";
import type { PsuContext } from "../integrations/enable-banking/types.ts";
import { CLIENT_IP_HEADER } from "../lib/client-ip.ts";
import type { Importer } from "./importer.ts";

const uuid = z.uuid();

/** The user's address and browser as the bank should see them (PSU headers). */
function psuOf(c: Context): PsuContext {
  return { ipAddress: c.req.header(CLIENT_IP_HEADER), userAgent: c.req.header("user-agent") };
}

export function syncRoutes({
  db,
  importer,
  mw: { requireSession, requireWorkspaceRole },
}: {
  db: Database;
  importer: Importer;
  mw: ReturnType<typeof authMiddleware>;
}) {
  async function ownConnection(workspaceId: string, id: string) {
    if (!uuid.safeParse(id).success) return undefined;
    const [row] = await db
      .select({ id: bankConnections.id })
      .from(bankConnections)
      .where(and(eq(bankConnections.workspaceId, workspaceId), eq(bankConnections.id, id)));
    return row;
  }

  const notFound = { error: "not_found" as const };

  return new Hono<SessionEnv>()
    .use("*", requireSession)
    .post(
      "/:workspaceId/bank/connections/:connectionId/sync",
      requireWorkspaceRole("editor"),
      async (c) => {
        const connection = await ownConnection(c.get("workspace").id, c.req.param("connectionId"));
        if (!connection) return c.json(notFound, 404);
        const outcome = await importer.syncNow(connection.id, {
          trigger: "manual",
          psu: psuOf(c),
        });
        switch (outcome.kind) {
          case "done":
            return c.json({ run: outcome.run });
          case "busy":
            return c.json({ error: "sync_running" as const }, 409);
          case "not_active":
            return c.json({ error: "not_active" as const, status: outcome.status }, 409);
          case "not_found":
            return c.json(notFound, 404);
        }
      },
    )
    .get(
      "/:workspaceId/bank/connections/:connectionId/runs",
      requireWorkspaceRole("viewer"),
      async (c) => {
        const connection = await ownConnection(c.get("workspace").id, c.req.param("connectionId"));
        if (!connection) return c.json(notFound, 404);
        const runs = await db
          .select()
          .from(importRuns)
          .where(eq(importRuns.connectionId, connection.id))
          .orderBy(desc(importRuns.startedAt))
          .limit(20);
        return c.json({ runs });
      },
    );
}
