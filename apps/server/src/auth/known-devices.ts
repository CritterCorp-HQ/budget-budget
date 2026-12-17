/** Password backoff only. This cookie never satisfies either authentication factor (ADR 0034). */
import { createHash, randomBytes } from "node:crypto";
import { createAuthMiddleware } from "better-auth/api";
import { and, eq, lt, or, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { knownDevices, sessions, users } from "../db/schema.ts";
import {
  BASE_DELAY_SECONDS,
  FORGET_AFTER_SECONDS,
  FREE_ATTEMPTS,
  MAX_DELAY_SECONDS,
  normalizeEmail,
  registerSignInAttempt,
} from "./sign-in-lockout.ts";

export const DEVICE_COOKIE = "known_device";
const lifetime = 90 * 86400;
const digest = (token: string) => createHash("sha256").update(token).digest("hex");

export async function countAttempt(db: Database, email: string, token: string | null) {
  if (token) {
    const device = await db.transaction(async (tx) => {
      // Serialize even simultaneous requests with copies of the same cookie.
      const [row] = await tx
        .select({ device: knownDevices })
        .from(knownDevices)
        .innerJoin(users, eq(users.id, knownDevices.userId))
        .where(
          and(
            eq(knownDevices.tokenHash, digest(token)),
            eq(users.email, normalizeEmail(email)),
            sql`${knownDevices.expiresAt} > now()`,
          ),
        )
        .for("update", { of: knownDevices });
      if (!row) return;
      const { tokenHash, lockedUntil, updatedAt, failures } = row.device;
      const now = Date.now();
      if (lockedUntil && lockedUntil.getTime() > now)
        return { tokenHash, retryAfterSeconds: Math.ceil((lockedUntil.getTime() - now) / 1000) };
      const count = now - updatedAt.getTime() > FORGET_AFTER_SECONDS * 1000 ? 1 : failures + 1;
      const delay = Math.min(MAX_DELAY_SECONDS, BASE_DELAY_SECONDS * 2 ** (count - FREE_ATTEMPTS));
      await tx
        .update(knownDevices)
        .set({
          failures: count,
          updatedAt: new Date(now),
          lockedUntil: count < FREE_ATTEMPTS ? null : new Date(now + delay * 1000),
        })
        .where(eq(knownDevices.tokenHash, tokenHash));
      return { tokenHash, retryAfterSeconds: null };
    });
    if (device) return device;
  }
  return { tokenHash: null, retryAfterSeconds: await registerSignInAttempt(db, email) };
}

// Must follow twoFactor: it deletes the provisional session and clears newSession for a challenge.
export function knownDevicePlugin(db: Database) {
  return {
    id: "known-device",
    hooks: {
      after: [
        {
          matcher: (ctx: { path?: string | undefined }) =>
            ctx.path === "/sign-in/email" || ctx.path?.startsWith("/two-factor/verify-") === true,
          handler: createAuthMiddleware(async (ctx) => {
            const session = ctx.context.newSession?.session;
            if (!session || ctx.context.returned instanceof Error) return;
            const cookie = ctx.context.createAuthCookie(DEVICE_COOKIE, {
              maxAge: lifetime,
              httpOnly: true,
              sameSite: "lax",
            });
            const previous = ctx.getCookie(cookie.name);
            const token = randomBytes(32).toString("hex");
            const issued = await db.transaction(async (tx) => {
              const [live] = await tx
                .select({ id: sessions.id })
                .from(sessions)
                .where(eq(sessions.id, session.id))
                .for("share");
              if (!live) return false;
              await tx
                .delete(knownDevices)
                .where(
                  and(
                    eq(knownDevices.userId, session.userId),
                    or(
                      lt(knownDevices.expiresAt, new Date()),
                      previous ? eq(knownDevices.tokenHash, digest(previous)) : undefined,
                    ),
                  ),
                );
              await tx.insert(knownDevices).values({
                tokenHash: digest(token),
                userId: session.userId,
                sessionId: session.id,
                expiresAt: new Date(Date.now() + lifetime * 1000),
              });
              return true;
            });
            if (issued) ctx.setCookie(cookie.name, token, cookie.attributes);
          }),
        },
      ],
    },
  };
}
