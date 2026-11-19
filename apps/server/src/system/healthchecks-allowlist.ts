/**
 * The Healthchecks allowlist (docs/integrations/healthchecks.md#allowlist-for-self-hosted-healthchecks):
 * which local hosts and networks ping URLs may point to. Instance-owner only; mounted under
 * `/api/admin` behind `requireInstanceOwner`.
 */
import { asc, count, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { Database } from "../db/client.ts";
import { healthcheckAllowlist } from "../db/schema.ts";
import { buildPolicy, parseAllowlistEntry } from "../integrations/healthchecks/network-guard.ts";
import { isUuid } from "../lib/uuid.ts";
import { jsonBody } from "../lib/validate.ts";

export const MAX_ALLOWLIST_ENTRIES = 100;

/** What pings may reach right now; read from the database before every check. */
export async function loadPingPolicy(db: Database) {
  const rows = await db
    .select({ kind: healthcheckAllowlist.kind, value: healthcheckAllowlist.value })
    .from(healthcheckAllowlist);
  return buildPolicy(rows);
}

const addEntry = z.object({ value: z.string().max(500) });

export function healthcheckAllowlistRoutes({ db }: { db: Database }) {
  const entries = () =>
    db
      .select({
        id: healthcheckAllowlist.id,
        kind: healthcheckAllowlist.kind,
        value: healthcheckAllowlist.value,
        createdAt: healthcheckAllowlist.createdAt,
      })
      .from(healthcheckAllowlist)
      .orderBy(asc(healthcheckAllowlist.kind), asc(healthcheckAllowlist.value));

  return new Hono()
    .get("/", async (c) => c.json({ entries: await entries() }))
    .post("/", jsonBody(addEntry), async (c) => {
      const parsed = parseAllowlistEntry(c.req.valid("json").value);
      if (!parsed.ok) return c.json({ error: "invalid_entry" as const, reason: parsed.error }, 400);
      const [existing] = await db.select({ n: count() }).from(healthcheckAllowlist);
      if ((existing?.n ?? 0) >= MAX_ALLOWLIST_ENTRIES) {
        return c.json({ error: "too_many_entries" as const }, 409);
      }
      const [created] = await db
        .insert(healthcheckAllowlist)
        .values({ kind: parsed.kind, value: parsed.value })
        .onConflictDoNothing()
        .returning({
          id: healthcheckAllowlist.id,
          kind: healthcheckAllowlist.kind,
          value: healthcheckAllowlist.value,
          createdAt: healthcheckAllowlist.createdAt,
        });
      if (!created) return c.json({ error: "duplicate_entry" as const }, 409);
      return c.json({ entry: created }, 201);
    })
    .delete("/:id", async (c) => {
      const id = c.req.param("id");
      if (!isUuid(id)) return c.json({ error: "not_found" as const }, 404);
      const deleted = await db
        .delete(healthcheckAllowlist)
        .where(eq(healthcheckAllowlist.id, id))
        .returning({ id: healthcheckAllowlist.id });
      if (deleted.length === 0) return c.json({ error: "not_found" as const }, 404);
      return c.body(null, 204);
    });
}
