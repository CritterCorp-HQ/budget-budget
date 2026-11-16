import { describe, expect, it } from "vitest";
import {
  type AppliedMigration,
  checkMigrationPath,
  type Migration,
  parseAppliedMigrations,
  readMigrations,
} from "./migrations.ts";

const m = (tag: string, when: number, hash = `h-${tag}`): Migration => ({ tag, when, hash });
const applied = (...migrations: Migration[]): AppliedMigration[] =>
  migrations.map((x) => ({ hash: x.hash, createdAt: x.when }));

const a = m("0000_a", 100);
const b = m("0001_b", 200);
const c = m("0002_c", 300);

describe("checkMigrationPath", () => {
  it("accepts a fresh database and a database behind the new version", () => {
    expect(checkMigrationPath([], [a, b])).toEqual({ pending: ["0000_a", "0001_b"], problems: [] });
    expect(checkMigrationPath(applied(a), [a, b, c])).toEqual({
      pending: ["0001_b", "0002_c"],
      problems: [],
    });
    expect(checkMigrationPath(applied(a, b), [a, b])).toEqual({ pending: [], problems: [] });
  });

  it("refuses a version that doesn't know an applied migration (downgrade, other branch)", () => {
    const { problems } = checkMigrationPath(applied(a, b, c), [a, b]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/doesn't know/);
  });

  it("refuses when an applied migration was edited", () => {
    const { problems } = checkMigrationPath(applied(a, b), [a, m("0001_b", 200, "edited")]);
    expect(problems).toEqual(["Migration 0001_b was changed after it had been applied."]);
  });

  it("refuses a new migration older than the newest applied one, which would be skipped", () => {
    const late = m("0002_late", 150);
    const { problems } = checkMigrationPath(applied(a, b), [a, late, b]);
    expect(problems.some((p) => p.includes("0002_late"))).toBe(true);
  });

  it("refuses a journal out of order", () => {
    expect(checkMigrationPath([], [b, a]).problems).toHaveLength(1);
  });
});

describe("reading migrations", () => {
  it("hashes the SQL files like Drizzle", () => {
    const journal = JSON.stringify({ entries: [{ tag: "0000_a", when: 1 }] });
    expect(readMigrations(journal, () => "select 1;")).toEqual([
      {
        tag: "0000_a",
        when: 1,
        // sha256("select 1;"), what Drizzle stores
        hash: "354b7196c9ba5fb4b21cf615bb6ec4cd5c07503c34229feef033fc081a8c03f4",
      },
    ]);
  });

  it("parses psql output", () => {
    expect(parseAppliedMigrations("abc|100\ndef|200\n")).toEqual([
      { hash: "abc", createdAt: 100 },
      { hash: "def", createdAt: 200 },
    ]);
    expect(parseAppliedMigrations("")).toEqual([]);
  });
});
