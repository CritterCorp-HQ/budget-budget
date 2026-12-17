/**
 * Per-account backoff for wrong passwords (ADR 0023), independent of the source IP.
 *
 * Every sign-in attempt for an email is counted *before* the password is checked (so parallel
 * guesses can't slip past the counter) and the counter is cleared by a successful sign-in. From
 * the {@link FREE_ATTEMPTS}th attempt on, the account is blocked for an exponentially growing time
 * (30 s, 60 s, … capped at 15 min); while it is blocked even the correct password is refused,
 * otherwise a guess during the lock would still be an oracle. The counter forgets failures after
 * {@link FORGET_AFTER_SECONDS} without an attempt. The key is the email, existing account or not.
 */
import { sql } from "drizzle-orm";
import { type Database, executedRows } from "../db/client.ts";
import { knownDevices, signInAttempts, users } from "../db/schema.ts";

export const FREE_ATTEMPTS = 5;
export const BASE_DELAY_SECONDS = 30;
export const MAX_DELAY_SECONDS = 15 * 60;
export const FORGET_AFTER_SECONDS = 60 * 60;

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

/**
 * Registers a sign-in attempt. Returns `null` when it may proceed, or the seconds the account
 * is still blocked.
 */
export async function registerSignInAttempt(db: Database, email: string): Promise<number | null> {
  const key = normalizeEmail(email);
  // One statement: the row lock serialises concurrent attempts, and the WHERE clause is
  // re-checked after waiting, so only attempts below the limit get counted and through.
  const counted = await db.execute(sql`
    insert into ${signInAttempts} (email, failures, updated_at)
    values (${key}, 1, now())
    on conflict (email) do update set
      failures = case
        when ${signInAttempts.updatedAt} < now() - make_interval(secs => ${FORGET_AFTER_SECONDS})
          then 1
        else ${signInAttempts.failures} + 1
      end,
      locked_until = case
        when (case
          when ${signInAttempts.updatedAt} < now() - make_interval(secs => ${FORGET_AFTER_SECONDS})
            then 1
          else ${signInAttempts.failures} + 1
        end) >= ${FREE_ATTEMPTS}
          then now() + make_interval(secs => least(
            ${MAX_DELAY_SECONDS}::double precision,
            ${BASE_DELAY_SECONDS}::double precision * power(2, (case
              when ${signInAttempts.updatedAt} < now() - make_interval(secs => ${FORGET_AFTER_SECONDS})
                then 1
              else ${signInAttempts.failures} + 1
            end) - ${FREE_ATTEMPTS}))
          )
        else null
      end,
      updated_at = now()
    where ${signInAttempts.lockedUntil} is null or ${signInAttempts.lockedUntil} <= now()
    returning 1
  `);
  if (executedRows(counted).length > 0) return null;
  const blocked = await db.execute(sql`
    select ceil(extract(epoch from (${signInAttempts.lockedUntil} - now())))::int as seconds
    from ${signInAttempts} where ${signInAttempts.email} = ${key}
  `);
  const seconds = Number(executedRows(blocked)[0]?.seconds ?? 1);
  return Math.max(1, seconds);
}

/** A correct password: forget the failures. */
export async function clearSignInAttempts(db: Database, email: string): Promise<boolean> {
  const cleared = await db.execute(sql`
    delete from ${signInAttempts} where ${signInAttempts.email} = ${normalizeEmail(email)}
    returning 1
  `);
  return executedRows(cleared).length > 0;
}

/** Operator recovery also resets a device throttled by a copied cookie. */
export async function clearAllSignInAttempts(db: Database, email: string) {
  return db.transaction(async (tx) => {
    const account = await clearSignInAttempts(tx, email);
    const devices = await tx.execute(sql`
      update ${knownDevices} set failures = 0, locked_until = null
      where user_id = (select id from ${users} where email = ${normalizeEmail(email)})
        and failures > 0 returning 1
    `);
    return account || executedRows(devices).length > 0;
  });
}
