/**
 * `/api/budgets/:budgetId/bank/connections/:connectionId/{sync,runs}`: "Sync now" and the
 * import history of a connection (docs/integrations/enable-banking.md#sync).
 */

import { getConnInfo } from "@hono/node-server/conninfo";
import { and, desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { authMiddleware, SessionEnv } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import { bankConnections, importRuns } from "../db/schema.ts";
import type { PsuContext } from "../integrations/enable-banking/types.ts";
import type { Importer } from "./importer.ts";

const uuid = z.uuid();

/** The user's address and browser as the bank should see them (PSU headers). */
function psuOf(c: Parameters<typeof getConnInfo>[0]): PsuContext {
  const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
  let socketAddress: string | undefined;
  try {
    socketAddress = getConnInfo(c).remote.address;
  } catch {
    // Not running on the Node server (tests): no socket.
  }
  return { ipAddress: forwarded || socketAddress, userAgent: c.req.header("user-agent") };
}

export function syncRoutes({
  db,
  importer,
  mw: { requireSession, requireBudgetRole },
}: {
  db: Database;
  importer: Importer;
  mw: ReturnType<typeof authMiddleware>;
}) {
  async function ownConnection(budgetId: string, id: string) {
    if (!uuid.safeParse(id).success) return undefined;
    const [row] = await db
      .select({ id: bankConnections.id })
      .from(bankConnections)
      .where(and(eq(bankConnections.budgetId, budgetId), eq(bankConnections.id, id)));
    return row;
  }

  const notFound = { error: "not_found" as const };

  return new Hono<SessionEnv>()
    .use("*", requireSession)
    .post(
      "/:budgetId/bank/connections/:connectionId/sync",
      requireBudgetRole("editor"),
      async (c) => {
        const connection = await ownConnection(c.get("budget").id, c.req.param("connectionId"));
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
      "/:budgetId/bank/connections/:connectionId/runs",
      requireBudgetRole("viewer"),
      async (c) => {
        const connection = await ownConnection(c.get("budget").id, c.req.param("connectionId"));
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
