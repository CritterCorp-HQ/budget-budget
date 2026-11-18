/**
 * Operator recovery for an account blocked by repeated wrong passwords (ADR 0023):
 *
 *   docker compose exec app node src/auth/clear-sign-in-lock-cli.ts <email>
 *
 * Removes the wrong-password counter of that email, so the next sign-in is counted from zero.
 */
import { loadConfig } from "../config.ts";
import { createDatabase } from "../db/client.ts";
import { clearSignInAttempts } from "./sign-in-lockout.ts";

const email = process.argv[2];
if (!email) {
  console.error("Usage: node src/auth/clear-sign-in-lock-cli.ts <email>");
  process.exit(2);
}

const { db, close } = createDatabase(loadConfig().DATABASE_URL);
try {
  if (await clearSignInAttempts(db, email)) {
    console.log(`Sign-in lock cleared for ${email}.`);
  } else {
    console.log(`No wrong-password counter for ${email}; nothing to clear.`);
  }
} finally {
  await close();
}
