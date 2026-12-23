import { is } from "drizzle-orm";
import { getTableConfig, PgTable, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import * as schema from "./schema.ts";

/**
 * Tables that belong to no workspace (ADR 0027): users, their login state, and the workspaces
 * themselves. Every other table must belong to exactly one workspace. Adding a table here is a
 * decision, not a way to make the test pass: data in such a table is visible across workspaces.
 */
const OUTSIDE_WORKSPACES = new Set([
  "users",
  "sessions",
  "auth_accounts",
  "verifications",
  "two_factors",
  "sign_in_attempts",
  "known_devices",
  "workspaces",
  // Budget Budget's own: the instance-wide allowlist and the user's personal API tokens.
  "healthcheck_allowlist",
  "api_tokens",
  // Budget Budget's own: public price indexes, the same for everyone (ADR 0102).
  "price_overview",
  "price_series",
  "price_index",
]);

/**
 * Tables (other than the allowed ones) that don't belong to a workspace. A table belongs to one
 * when a NOT NULL foreign key with `on delete cascade` leads to `workspaces`, directly or through
 * tables that do (e.g. lines → their document → workspace). So every row has exactly one
 * workspace, and deleting a workspace deletes all of its data.
 */
function tablesOutsideWorkspaces(tables: PgTable[], allowed: ReadonlySet<string>): string[] {
  const byName = new Map(tables.map((table) => [getTableConfig(table).name, table]));
  const memo = new Map<string, boolean>();

  function belongs(name: string, visiting: Set<string>): boolean {
    if (name === "workspaces") return true;
    const known = memo.get(name);
    if (known !== undefined) return known;
    const table = byName.get(name);
    if (!table || visiting.has(name)) return false;
    visiting.add(name);
    const result = getTableConfig(table).foreignKeys.some((fk) => {
      const { columns, foreignTable } = fk.reference();
      return (
        fk.onDelete === "cascade" &&
        columns.every((column) => column.notNull) &&
        belongs(getTableConfig(foreignTable).name, visiting)
      );
    });
    visiting.delete(name);
    memo.set(name, result);
    return result;
  }

  return [...byName.keys()].filter((name) => !allowed.has(name) && !belongs(name, new Set()));
}

const schemaTables: PgTable[] = Object.values(schema as Record<string, unknown>).filter(
  (value): value is PgTable => is(value, PgTable),
);

describe("workspace isolation (ADR 0027)", () => {
  it("puts every table of the schema into a workspace, except the platform's own", () => {
    expect(tablesOutsideWorkspaces(schemaTables, OUTSIDE_WORKSPACES)).toEqual([]);
  });

  it("names only tables that exist in the list of exceptions", () => {
    const names = new Set(schemaTables.map((table) => getTableConfig(table).name));
    expect([...OUTSIDE_WORKSPACES].filter((name) => !names.has(name))).toEqual([]);
  });

  describe("the check itself", () => {
    const notes = pgTable("notes", {
      id: uuid().primaryKey(),
      workspaceId: uuid()
        .notNull()
        .references(() => schema.workspaces.id, { onDelete: "cascade" }),
    });
    const noteLines = pgTable("note_lines", {
      id: uuid().primaryKey(),
      noteId: uuid()
        .notNull()
        .references(() => notes.id, { onDelete: "cascade" }),
    });
    const orphans = pgTable("orphans", { id: uuid().primaryKey(), name: text() });
    const optional = pgTable("optional", {
      id: uuid().primaryKey(),
      workspaceId: uuid().references(() => schema.workspaces.id, { onDelete: "cascade" }),
    });
    const kept = pgTable("kept", {
      id: uuid().primaryKey(),
      workspaceId: uuid()
        .notNull()
        .references(() => schema.workspaces.id, { onDelete: "restrict" }),
    });
    const check = (...tables: PgTable[]) =>
      tablesOutsideWorkspaces([...schemaTables, ...tables], OUTSIDE_WORKSPACES);

    it("accepts tables linked directly or through another table", () => {
      expect(check(notes, noteLines)).toEqual([]);
    });

    it("rejects tables without a link, with an optional one, or one that doesn't cascade", () => {
      expect(check(orphans, optional, kept)).toEqual(["orphans", "optional", "kept"]);
    });

    it("rejects a table whose parent is not in a workspace", () => {
      const lines = pgTable("orphan_lines", {
        id: uuid().primaryKey(),
        orphanId: uuid()
          .notNull()
          .references(() => orphans.id, { onDelete: "cascade" }),
      });
      expect(check(orphans, lines)).toEqual(["orphans", "orphan_lines"]);
    });
  });
});
