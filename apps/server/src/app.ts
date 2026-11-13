import type { UpdaterStatus } from "@budget-budget/updater";
import { serveStatic } from "@hono/node-server/serve-static";
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import type { Database } from "./db/client.ts";
import { type UpdaterClient, UpdaterError } from "./system/updater-client.ts";

export interface AppDeps {
  db: Database;
  version: string;
  webDist?: string | undefined;
  updater?: UpdaterClient | undefined;
}

export function createApi({ db, version, updater }: AppDeps) {
  /** Runs an updater call and folds "not configured" and "unreachable" into the response. */
  async function updaterInfo(call: (client: UpdaterClient) => Promise<UpdaterStatus>) {
    if (!updater) return { kind: "unconfigured" as const };
    try {
      return { kind: "ok" as const, status: await call(updater) };
    } catch (error) {
      if (error instanceof UpdaterError && error.status === 409) {
        // Another check or update is running; show its progress instead.
        return updaterInfo((u) => u.status());
      }
      return { kind: "unreachable" as const, message: String(error) };
    }
  }

  return new Hono()
    .get("/health", async (c) => {
      try {
        await db.execute(sql`select 1`);
        return c.json({ status: "ok" as const, version });
      } catch {
        return c.json({ status: "degraded" as const, version }, 503);
      }
    })
    .get("/admin/system", async (c) =>
      c.json({ version, updater: await updaterInfo((u) => u.status()) }),
    )
    .post("/admin/system/check", async (c) =>
      c.json({ version, updater: await updaterInfo((u) => u.check()) }),
    )
    .post("/admin/system/update", async (c) =>
      c.json({ version, updater: await updaterInfo((u) => u.update()) }),
    );
}

export function createApp(deps: AppDeps) {
  const app = new Hono()
    .route("/api", createApi(deps))
    .all("/api/*", (c) => c.json({ error: "not_found" }, 404));

  if (deps.webDist) {
    const root = deps.webDist;
    app.use("/*", serveStatic({ root }));
    // Client-side routing: everything that isn't a file or API call gets the SPA shell.
    app.get("*", serveStatic({ root, path: "index.html" }));
  }

  return app;
}
