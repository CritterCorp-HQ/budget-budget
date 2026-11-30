/**
 * Recovery for a user who lost their authenticator and backup codes (ADR 0021):
 *
 *   docker compose exec app node src/auth/disable-2fa-cli.ts <email>
 *
 * Removes the user's second factor and signs them out everywhere; they log in with their password
 * and can set up two-factor authentication again from "Konto & Sicherheit".
 */
import { loadConfig } from "../config.ts";
import { createDatabase } from "../db/client.ts";
import { disableTwoFactorByEmail } from "./two-factor-admin.ts";

const email = process.argv[2];
if (!email) {
  console.error("Usage: node src/auth/disable-2fa-cli.ts <email>");
  process.exit(2);
}

const { db, close } = createDatabase(loadConfig().DATABASE_URL);
try {
  if (await disableTwoFactorByEmail(db, email)) {
    console.log(`Two-factor authentication disabled for ${email}.`);
  } else {
    console.error(`No user with the email ${email}.`);
    process.exitCode = 1;
  }
} finally {
  await close();
}
