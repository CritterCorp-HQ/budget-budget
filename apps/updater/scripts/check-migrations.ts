// CI: every database the app can be running on must have a valid migration path to this
// commit's migrations (see src/migrations.ts). Checks against the given base refs (the target
// branch of a pull request, the previous commit on main) and every release tag.
//   node apps/updater/scripts/check-migrations.ts [<ref> …]
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { checkMigrationPath, type Migration, readMigrations } from "../src/migrations.ts";

const DIR = "apps/server/drizzle";
const git = (...args: string[]) =>
  execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

function migrationsAt(ref: string): Migration[] | null {
  let journal: string;
  try {
    journal = git("show", `${ref}:${DIR}/meta/_journal.json`);
  } catch {
    return null; // no migrations at that ref (or unknown ref)
  }
  return readMigrations(journal, (tag) => git("show", `${ref}:${DIR}/${tag}.sql`));
}

const head = readMigrations(readFileSync(`${DIR}/meta/_journal.json`, "utf8"), (tag) =>
  readFileSync(`${DIR}/${tag}.sql`, "utf8"),
);
const refs = [
  ...process.argv.slice(2).filter((ref) => ref && !/^0+$/.test(ref)),
  ...git("tag", "--list", "v*").split("\n").filter(Boolean),
];

let failed = false;
for (const [from, base] of [
  ["an empty database", [] as Migration[]] as const,
  ...refs.map((ref) => [ref, migrationsAt(ref)] as const),
]) {
  if (!base) {
    console.log(`- ${from}: no migrations there, skipped`);
    continue;
  }
  const applied = base.map((m) => ({ hash: m.hash, createdAt: m.when }));
  const { pending, problems } = checkMigrationPath(applied, head);
  if (problems.length > 0) {
    failed = true;
    console.log(`✗ ${from}:`);
    for (const problem of problems) console.log(`    ${problem}`);
  } else {
    console.log(`✓ ${from}: ${pending.length} pending (${pending.join(", ") || "none"})`);
  }
}
if (failed) {
  console.log(
    "\nMigrations on main are never edited or removed, and new ones must be newer than every " +
      "existing one (regenerate it after rebasing: drop the file and journal entry, db:generate).",
  );
  process.exit(1);
}
