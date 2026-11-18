/**
 * Authentication with better-auth (ADR 0007): email + password, cookie sessions in PostgreSQL,
 * mounted under `/api/auth/*`.
 *
 * Who may sign up is decided here, in one place (`user.create.before`), so no route can
 * accidentally bypass it:
 * - on a fresh installation (no users) anyone may — and becomes the **instance owner**;
 * - afterwards only with a valid invitation. The invitation routes run the sign-up inside
 *   {@link withInvitation}; calling `/api/auth/sign-up/email` directly is rejected.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { MIN_PASSWORD_LENGTH } from "@budget-budget/core";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { twoFactor } from "better-auth/plugins";
import { count } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { authAccounts, sessions, twoFactors, users, verifications } from "../db/schema.ts";
import { CLIENT_IP_HEADER } from "../lib/client-ip.ts";
import { findOpenInvitation } from "./invitations.ts";
import { isBreachedPassword } from "./pwned-passwords.ts";
import { clearSignInAttempts, registerSignInAttempt } from "./sign-in-lockout.ts";

export interface AuthOptions {
  db: Database;
  secret: string;
  /** Public URL (`APP_URL`). */
  baseURL: string;
  /**
   * better-auth's rate limiter, keyed by the client IP that `clientIpMiddleware` resolved (#58).
   * On unless switched off (tests switch it off except where they check the limits).
   */
  rateLimit?: { enabled: boolean };
  /**
   * Reject passwords that appear in known breaches (Have I Been Pwned range API, ADR 0022) on
   * sign-up and password change. `fetch` is injected so tests run without network.
   */
  breachCheck?: { fetch: typeof globalThis.fetch; onError?: (error: unknown) => void } | undefined;
  /** Replaces better-auth's scrypt, which is deliberately slow. For tests only. */
  passwordHasher?: {
    hash: (password: string) => Promise<string>;
    verify: (data: { hash: string; password: string }) => Promise<boolean>;
  };
}

/** The invitation token a sign-up is currently running under (set by the invitation routes only). */
const signUpInvitation = new AsyncLocalStorage<{ token: string }>();

export function withInvitation<T>(token: string, run: () => Promise<T>): Promise<T> {
  return signUpInvitation.run({ token }, run);
}

export const SIGNUP_CLOSED = "SIGNUP_CLOSED";
export const PASSWORD_COMPROMISED = "PASSWORD_COMPROMISED";
export const SIGN_IN_LOCKED = "SIGN_IN_LOCKED";

const signInEmail = (ctx: { path: string; body?: unknown }) => {
  if (ctx.path !== "/sign-in/email") return undefined;
  const email = (ctx.body as Record<string, unknown> | undefined)?.email;
  return typeof email === "string" && email.trim() !== "" ? email : undefined;
};

/** Endpoints that set a new password, and the body field that carries it. */
const NEW_PASSWORD_FIELD: Record<string, string> = {
  "/sign-up/email": "password",
  "/change-password": "newPassword",
};

export function createAuth({
  db,
  secret,
  baseURL,
  rateLimit,
  breachCheck,
  passwordHasher,
}: AuthOptions) {
  return betterAuth({
    baseURL,
    basePath: "/api/auth",
    secret,
    rateLimit: { enabled: rateLimit?.enabled ?? true },
    // Only our own header, never `X-Forwarded-For` directly: the client could choose that one.
    advanced: { ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] } },
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: {
        user: users,
        session: sessions,
        account: authAccounts,
        verification: verifications,
        twoFactor: twoFactors,
      },
    }),
    plugins: [
      // Optional TOTP second factor with backup codes (ADR 0021). After a correct password a user
      // with 2FA gets no session, only a short-lived challenge cookie; `/two-factor/verify-*`
      // turn it into a session. The plugin rate limits these paths and locks an account after
      // repeated wrong codes. Secrets and backup codes are stored encrypted with `secret`.
      twoFactor({ issuer: "Budget Budget" }),
    ],
    emailAndPassword: {
      enabled: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      autoSignIn: true,
      ...(passwordHasher && { password: passwordHasher }),
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // Per-account backoff (ADR 0023): count the attempt before the password is checked.
        const email = signInEmail(ctx);
        if (email) {
          const retryAfterSeconds = await registerSignInAttempt(db, email);
          if (retryAfterSeconds !== null) {
            throw new APIError("TOO_MANY_REQUESTS", {
              code: SIGN_IN_LOCKED,
              message: "Too many wrong passwords. Try again later.",
              retryAfterSeconds,
            });
          }
        }
        const field = NEW_PASSWORD_FIELD[ctx.path];
        const password = field && (ctx.body as Record<string, unknown> | undefined)?.[field];
        if (!breachCheck || typeof password !== "string") return;
        if (password.length < MIN_PASSWORD_LENGTH) return; // better-auth rejects it with its own error
        if (await isBreachedPassword(password, breachCheck.fetch, breachCheck.onError)) {
          throw new APIError("BAD_REQUEST", {
            code: PASSWORD_COMPROMISED,
            message: "This password appears in known data breaches. Choose a different one.",
          });
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        const email = signInEmail(ctx);
        // A correct password (with or without a pending second factor) clears the counter.
        if (email && !(ctx.context.returned instanceof Error)) await clearSignInAttempts(db, email);
      }),
    },
    user: {
      additionalFields: {
        // Never settable from a request: decided by the sign-up hook below.
        instanceRole: { type: "string", required: false, input: false, defaultValue: "member" },
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(users);
            if (n === 0) {
              // Two simultaneous first sign-ups both get here; the unique index
              // `users_one_instance_owner` lets only one of the inserts through.
              return { data: { ...user, instanceRole: "owner" } };
            }
            const invitation = signUpInvitation.getStore();
            const open = invitation && (await findOpenInvitation(db, invitation.token));
            if (!open || (open.email && open.email.toLowerCase() !== user.email.toLowerCase())) {
              throw new APIError("FORBIDDEN", {
                code: SIGNUP_CLOSED,
                message: "Sign-up is closed. Ask for an invitation.",
              });
            }
            return { data: { ...user, instanceRole: "member" } };
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
