import { serveStatic } from "@hono/node-server/serve-static";
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import type { Database } from "./db/client.ts";

export interface AppDeps {
  db: Database;
  version: string;
  webDist?: string | undefined;
}

export function createApi({ db, version }: AppDeps) {
  return new Hono().get("/health", async (c) => {
    try {
      await db.execute(sql`select 1`);
      return c.json({ status: "ok" as const, version });
    } catch {
      return c.json({ status: "degraded" as const, version }, 503);
    }
  });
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
