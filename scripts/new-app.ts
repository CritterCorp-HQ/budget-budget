/**
 * Turns a fresh clone of the template into a new app (docs/template.md):
 *
 *   node scripts/new-app.ts <slug> "<Display Name>" [--owner <github-owner>]
 *
 * Replaces the template's name in every tracked file: `app-template` (package scope, image,
 * repository), `App Template` (UI and docs), `APP_TEMPLATE` / `app_template` (env variables,
 * identifiers), and with `--owner` the GitHub owner (image path, signing identity, docs).
 * Run it once, right after cloning; it refuses to run when the template's name is gone.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const TEMPLATE_OWNER = "Frdnspnzr";
const usage = 'usage: node scripts/new-app.ts <slug> "<Display Name>" [--owner <github-owner>]';

const args = process.argv.slice(2);
const ownerIndex = args.indexOf("--owner");
const owner = ownerIndex >= 0 ? args[ownerIndex + 1] : TEMPLATE_OWNER;
const [slug, displayName] = ownerIndex >= 0 ? args.toSpliced(ownerIndex, 2) : args;

if (!slug || !displayName || !owner) {
  console.error(usage);
  process.exit(2);
}
if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(slug)) {
  console.error(`slug must be lower-case kebab-case (e.g. "garden-log"), got "${slug}"`);
  process.exit(2);
}
if (!/^[A-Za-z0-9-]+$/.test(owner)) {
  console.error(`not a GitHub owner: "${owner}"`);
  process.exit(2);
}

const snake = slug.replaceAll("-", "_");
/** Longest first, so `app-template` inside a path is handled by the owner rule, not twice. */
const replacements: [string | RegExp, string][] = [
  [new RegExp(`${TEMPLATE_OWNER}/app-template`, "g"), `${owner}/${slug}`],
  [
    new RegExp(`${TEMPLATE_OWNER.toLowerCase()}/app-template`, "g"),
    `${owner.toLowerCase()}/${slug}`,
  ],
  [new RegExp(`-u ${TEMPLATE_OWNER}\\b`, "g"), `-u ${owner}`],
  ["app-template", slug],
  ["App Template", displayName],
  ["APP_TEMPLATE", snake.toUpperCase()],
  ["app_template", snake],
];

const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
  .split("\0")
  .filter((file) => file !== "" && file !== "scripts/new-app.ts");

let changed = 0;
let found = false;
for (const file of files) {
  const buffer = readFileSync(file);
  // Binary files (images) stay as they are.
  if (buffer.includes(0)) continue;
  const before = buffer.toString("utf8");
  let after = before;
  for (const [from, to] of replacements) {
    after = typeof from === "string" ? after.replaceAll(from, to) : after.replace(from, to);
  }
  if (before.includes("app-template")) found = true;
  if (after !== before) {
    writeFileSync(file, after);
    changed += 1;
  }
}

if (!found) {
  console.error("The template's name is not in this repository any more: nothing to do.");
  process.exit(1);
}
console.log(`Renamed to ${displayName} (${slug}, ${owner}) in ${changed} files.`);
console.log(
  "Next: corepack pnpm install && corepack pnpm fix, then docs/template.md#after-renaming.",
);
