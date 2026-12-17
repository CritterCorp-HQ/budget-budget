/**
 * Operator recovery for a user who lost both their authenticator and their backup codes
 * (ADR 0021). Used by `disable-2fa-cli.ts`; the instance admin has database access anyway, so this
 * adds no new privilege — it only saves them from writing SQL.
 */
import { and, eq, like, or, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { knownDevices, sessions, twoFactors, users, verifications } from "../db/schema.ts";

/**
 * Turns two-factor authentication off for the user with this email: removes the TOTP secret and
 * backup codes, the "trusted device" records and all sessions (so every device signs in again).
 * Returns false when no such user exists.
 */
export async function disableTwoFactorByEmail(db: Database, email: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [user] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(sql`lower(${users.email})`, email.trim().toLowerCase()));
    if (!user) return false;
    await tx.update(users).set({ twoFactorEnabled: false }).where(eq(users.id, user.id));
    await tx.delete(twoFactors).where(eq(twoFactors.userId, user.id));
    // Trusted-device records and pending second-factor challenges carry the user id as value.
    await tx
      .delete(verifications)
      .where(
        and(
          eq(verifications.value, user.id),
          or(
            like(verifications.identifier, "trust-device-%"),
            like(verifications.identifier, "2fa-%"),
          ),
        ),
      );
    await tx.delete(sessions).where(eq(sessions.userId, user.id));
    await tx.delete(knownDevices).where(eq(knownDevices.userId, user.id));
    return true;
  });
}
