import type { ExtractTablesWithRelations } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.ts";

export const drizzleOptions = { schema, casing: "snake_case" } as const;

export function createDatabase(url: string) {
  const sql = postgres(url, { max: 10 });
  const db = drizzle(sql, drizzleOptions);
  return { db, close: () => sql.end({ timeout: 5 }) };
}

/**
 * The rows of a raw `db.execute` result: postgres-js (production) returns them as an array,
 * PGlite (tests) as `{ rows }`.
 */
export function executedRows(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) return result;
  return (result as { rows?: Record<string, unknown>[] }).rows ?? [];
}

/**
 * The driver-independent database type: production uses postgres-js, tests use PGlite
 * (real PostgreSQL in WebAssembly); both are `PgDatabase`s.
 */
export type Database = PgDatabase<
  PgQueryResultHKT,
  typeof schema,
  ExtractTablesWithRelations<typeof schema>
>;
