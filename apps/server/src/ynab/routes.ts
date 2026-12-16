/**
 * `/api/ynab`: import a YNAB budget as a new budget (docs/integrations/ynab.md, ADR 0017).
 *
 * Any logged-in user may import; the result is always a new budget they own. The personal access
 * token comes in the request body, is used for the YNAB request(s) of that one call and is
 * neither stored nor logged.
 */
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { authMiddleware, SessionEnv } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import { YnabClient, YnabError } from "../integrations/ynab/client.ts";
import type { Today } from "../lib/clock.ts";
import { jsonBody } from "../lib/validate.ts";
import { writeImport } from "./import.ts";
import { mapYnabBudget, YnabMappingError } from "./mapping.ts";

// Header-safe, so a malformed token fails here instead of inside fetch.
const token = z
  .string()
  .trim()
  .min(8)
  .max(512)
  .regex(/^[\x21-\x7e]+$/);
const listBudgets = z.object({ token });
const importBudget = z.object({
  token,
  ynabBudgetId: z.string().regex(/^[A-Za-z0-9-]{1,64}$/),
  /** Name of the new budget; defaults to the YNAB budget's. */
  name: z.string().trim().min(1).max(100).optional(),
  /** For a budget whose currency YNAB doesn't state. */
  currency: z
    .string()
    .regex(/^[A-Za-z]{3}$/)
    .transform((c) => c.toUpperCase())
    .optional(),
  /** Map and check without keeping anything; returns the same report. */
  dryRun: z.boolean().default(false),
});

export function ynabRoutes({
  db,
  fetch,
  today,
  mw: { requireSession },
}: {
  db: Database;
  fetch: typeof globalThis.fetch;
  today: Today;
  mw: ReturnType<typeof authMiddleware>;
}) {
  return new Hono<SessionEnv>()
    .use("*", requireSession)
    .use(
      "*",
      bodyLimit({
        maxSize: 16 * 1024,
        onError: (c) => c.json({ error: "payload_too_large" as const }, 413),
      }),
    )
    .post("/budgets", jsonBody(listBudgets), async (c) => {
      try {
        const client = new YnabClient(c.req.valid("json").token, { fetch, timeoutMs: 30_000 });
        const list = await client.listBudgets();
        return c.json({
          budgets: list.map((b) => ({
            id: b.id,
            name: b.name,
            lastModifiedOn: b.last_modified_on ?? null,
            currency: b.currency_format?.iso_code ?? null,
          })),
        });
      } catch (error) {
        const f = failure(error);
        return c.json(f.body, f.status);
      }
    })
    .post("/import", jsonBody(importBudget), async (c) => {
      const input = c.req.valid("json");
      try {
        // One full-budget request per import (YNAB allows 200 requests per hour).
        const client = new YnabClient(input.token, { fetch });
        const source = await client.getBudget(input.ynabBudgetId);
        const plan = mapYnabBudget(source, {
          today: today(),
          name: input.name,
          currency: input.currency,
        });
        const { workspaceId, report } = await writeImport(db, {
          userId: c.get("user").id,
          plan,
          dryRun: input.dryRun,
        });
        return c.json({ workspaceId, report });
      } catch (error) {
        const f = failure(error);
        return c.json(f.body, f.status);
      }
    });
}

/** Maps what can go wrong to a response; anything else is a bug and propagates as a 500. */
function failure(error: unknown) {
  if (error instanceof YnabError) {
    switch (error.kind) {
      case "unauthorized":
        return { body: { error: "invalid_token" as const }, status: 400 as const };
      case "forbidden":
        return {
          body: { error: "ynab_forbidden" as const, detail: error.detail },
          status: 400 as const,
        };
      case "not_found":
        return { body: { error: "ynab_budget_not_found" as const }, status: 404 as const };
      case "rate_limited":
        return { body: { error: "ynab_rate_limited" as const }, status: 429 as const };
      default:
        return {
          body: { error: "ynab_unavailable" as const, detail: error.detail },
          status: 502 as const,
        };
    }
  }
  if (error instanceof YnabMappingError) {
    return {
      body: { error: "import_failed" as const, code: error.code, message: error.message },
      status: 422 as const,
    };
  }
  throw error;
}
