import { createHash } from "node:crypto";

/**
 * Drizzle's migrator (drizzle-orm/pg-core) reads only the newest row of
 * drizzle.__drizzle_migrations and runs every journal entry whose `when` is newer, all in one
 * transaction. It never compares hashes. So a migration that was removed, edited or has an
 * older timestamp than the database's newest one is skipped *silently*, and running an older
 * version is not noticed. checkMigrationPath finds these cases before an update.
 */

/** A migration of a build: journal entry plus the hash Drizzle stores for it. */
export interface Migration {
  tag: string;
  /** Journal `when`, stored by Drizzle as `created_at`. */
  when: number;
  /** sha256 of the SQL file, as Drizzle computes it. */
  hash: string;
}

/** A row of drizzle.__drizzle_migrations. */
export interface AppliedMigration {
  hash: string;
  createdAt: number;
}

export interface MigrationCheck {
  /** Migrations the new version will run, in order. */
  pending: string[];
  /** Why there is no valid path; empty if there is one. */
  problems: string[];
}

export function checkMigrationPath(
  applied: AppliedMigration[],
  target: Migration[],
): MigrationCheck {
  const problems: string[] = [];
  for (let i = 1; i < target.length; i++) {
    const [previous, current] = [target[i - 1], target[i]];
    if (previous && current && current.when <= previous.when) {
      problems.push(
        `Migration ${current.tag} is older than ${previous.tag} before it; ` +
          "the migrator would skip it.",
      );
    }
  }

  const byWhen = new Map(target.map((m) => [m.when, m]));
  for (const row of applied) {
    const migration = byWhen.get(row.createdAt);
    if (!migration) {
      problems.push(
        `The database has a migration from ${new Date(row.createdAt).toISOString()} that the new ` +
          "version doesn't know (an older version, or a build from another branch).",
      );
    } else if (migration.hash !== row.hash) {
      problems.push(`Migration ${migration.tag} was changed after it had been applied.`);
    }
  }

  const appliedWhen = new Set(applied.map((row) => row.createdAt));
  const newest = Math.max(Number.NEGATIVE_INFINITY, ...applied.map((row) => row.createdAt));
  const pending = target.filter((m) => !appliedWhen.has(m.when));
  for (const migration of pending) {
    if (migration.when <= newest) {
      problems.push(
        `Migration ${migration.tag} is older than the newest applied one; the migrator would ` +
          "skip it.",
      );
    }
  }
  return { pending: pending.map((m) => m.tag), problems };
}

/** The migrations of a Drizzle migrations folder, from its journal and SQL files. */
export function readMigrations(journalJson: string, readSql: (tag: string) => string): Migration[] {
  const journal = JSON.parse(journalJson) as { entries: { tag: string; when: number }[] };
  return journal.entries.map((entry) => ({
    tag: entry.tag,
    when: entry.when,
    hash: createHash("sha256").update(readSql(entry.tag)).digest("hex"),
  }));
}

/** psql `-At -F '|'` output of `select hash, created_at …`. */
export function parseAppliedMigrations(output: string): AppliedMigration[] {
  return output
    .split("\n")
    .filter((line) => line.includes("|"))
    .map((line) => {
      const [hash = "", createdAt = ""] = line.trim().split("|");
      return { hash, createdAt: Number(createdAt) };
    });
}
