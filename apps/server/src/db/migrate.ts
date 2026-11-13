import { fileURLToPath } from "node:url";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import type * as schema from "./schema.ts";

/** Where the generated SQL lives; tests apply the same files to PGlite. */
export const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

export function runMigrations(db: PostgresJsDatabase<typeof schema>): Promise<void> {
  return migrate(db, { migrationsFolder });
}
