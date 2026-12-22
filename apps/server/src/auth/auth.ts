/**
 * Authentication with better-auth (ADR 0007): email + password, cookie sessions in PostgreSQL,
 * mounted under `/api/auth/*`.
 *
 * Who may sign up is decided here, in one place (`user.create.before`), so no route can
 * accidentally bypass it:
 * - on a fresh installation (no users) the setup token is required — and becomes the **instance owner**;
 * - afterwards only with a valid invitation. The invitation routes run the sign-up inside
 *   a transaction with the invitation claim; calling `/api/auth/sign-up/email` directly is rejected.
 */
import { timingSafeEqual } from "node:crypto";
import { MIN_PASSWORD_LENGTH, normalizeUserName } from "@budget-budget/core";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { twoFactor } from "better-auth/plugins";
import { count, eq } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import {
  authAccounts,
  knownDevices,
  sessions,
  twoFactors,
  users,
  verifications,
} from "../db/schema.ts";
import { CLIENT_IP_HEADER } from "../lib/client-ip.ts";
import { acceptInvitation, findOpenInvitation, hashToken } from "./invitations.ts";
import { countAttempt, DEVICE_COOKIE, knownDevicePlugin } from "./known-devices.ts";
import { isBreachedPassword } from "./pwned-passwords.ts";
import {
  discardIfDead,
  SESSION_IDLE_SECONDS,
  SESSION_REFRESH_SECONDS,
  settleNewSession,
} from "./sessions.ts";
import { clearSignInAttempts } from "./sign-in-lockout.ts";

export interface AuthOptions {
  db: Database;
  secret: string;
  setupToken: string | undefined;
  /** Public URL (`APP_URL`). */
  baseURL: string;
  /**
   * better-auth's rate limiter, keyed by the client IP that `clientIpMiddleware` resolved (BB-7).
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

export const SIGNUP_CLOSED = "SIGNUP_CLOSED";
export const PASSWORD_COMPROMISED = "PASSWORD_COMPROMISED";
export const SIGN_IN_LOCKED = "SIGN_IN_LOCKED";
export const ACCOUNT_DISABLED = "ACCOUNT_DISABLED";
export const INVALID_NAME = "INVALID_NAME";

const signInEmail = (ctx: { path: string; body?: unknown }) => {
  if (ctx.path !== "/sign-in/email") return undefined;
  const email = (ctx.body as Record<string, unknown> | undefined)?.email;
  return typeof email === "string" && email.trim() !== "" ? email : undefined;
};

/**
 * better-auth's own endpoints that set the profile (the invitation sign-up goes through
 * `/sign-up/email` too): the name is checked like everywhere else, and an image is refused, since
 * nothing shows one. Returns the body with the normalized name.
 */
const PROFILE_PATHS = new Set(["/sign-up/email", "/update-user"]);

function checkedProfile(body: unknown): Record<string, unknown> | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const fields = body as Record<string, unknown>;
  if (fields.image !== undefined) {
    throw new APIError("BAD_REQUEST", { code: "IMAGE_NOT_ALLOWED", message: "No image." });
  }
  if (fields.name === undefined) return undefined;
  const name = typeof fields.name === "string" ? normalizeUserName(fields.name) : null;
  if (name === null) {
    throw new APIError("BAD_REQUEST", { code: INVALID_NAME, message: "Invalid name." });
  }
  return { ...fields, name };
}

/** Endpoints that set a new password, and the body field that carries it. */
const NEW_PASSWORD_FIELD: Record<string, string> = {
  "/sign-up/email": "password",
  "/change-password": "newPassword",
};

export function createAuth(options: AuthOptions) {
  const auth = buildAuth(options);
  return Object.assign(auth, {
    // The adapter and our hooks normally use independent queries. Bind both to the
    // same transaction so even a concurrent /accept rolls back the losing account.
    async signUpInvited(
      token: string,
      body: { name: string; email: string; password: string },
      headers: Headers,
    ) {
      return options.db.transaction(async (db) => {
        // Same hooks, password rules, hasher and breach check. Two-factor registers
        // stateless handlers. The limiter store is module-wide and its HTTP middleware
        // does not run on direct API calls, just as before.
        const scoped = buildAuth({ ...options, db }, token);
        const result = await scoped.api.signUpEmail({ body, headers, returnHeaders: true });
        const accepted = await acceptInvitation(db, result.response.user, token);
        if (!accepted.ok)
          throw new APIError("CONFLICT", {
            code: SIGNUP_CLOSED,
            message: "Invitation unavailable.",
          });
        return { headers: result.headers, workspaceId: accepted.workspaceId };
      });
    },
  });
}

function buildAuth(
  { setupToken, db, secret, baseURL, rateLimit, breachCheck, passwordHasher }: AuthOptions,
  invitation?: string,
) {
  const deviceAttempts = new WeakMap<Request, string>();
  return betterAuth({
    baseURL,
    // The main instance already emits configuration warnings at startup.
    ...(invitation && { logger: { level: "error" as const } }),
    basePath: "/api/auth",
    secret,
    rateLimit: { enabled: rateLimit?.enabled ?? true },
    // Idle timeout and refresh interval; the absolute maximum is enforced in `requireSession`
    // (ADR 0024), better-auth has no such limit.
    session: { expiresIn: SESSION_IDLE_SECONDS, updateAge: SESSION_REFRESH_SECONDS },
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
      knownDevicePlugin(db),
    ],
    emailAndPassword: {
      enabled: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      autoSignIn: true,
      ...(passwordHasher && { password: passwordHasher }),
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // better-auth's own session list contains the secret tokens; ours (`/api/account/sessions`)
        // doesn't, so the built-in one is not reachable (ADR 0024).
        if (ctx.path === "/list-sessions") {
          throw new APIError("NOT_FOUND", { message: "Not found" });
        }
        const profile = PROFILE_PATHS.has(ctx.path) ? checkedProfile(ctx.body) : undefined;
        // better-auth's own endpoints (change password, two-factor settings, get-session, ...)
        // read sessions themselves. Make them see what `requireSession` sees: no session of a
        // disabled account and none past the maximum age (ADR 0024). Only for real requests;
        // our own `getSession` calls are checked in `requireSession`.
        if (ctx.request?.headers.get("cookie")) {
          const current = await getSessionFromCtx(ctx);
          if (current && (await discardIfDead(db, current))) ctx.context.session = null;
        }
        // Password backoff (ADR 0034): count the attempt before the password is checked.
        const email = signInEmail(ctx);
        if (email) {
          const cookie = ctx.context.createAuthCookie(DEVICE_COOKIE);
          const { tokenHash, retryAfterSeconds } = await countAttempt(
            db,
            email,
            ctx.getCookie(cookie.name),
          );
          if (tokenHash && ctx.request) deviceAttempts.set(ctx.request, tokenHash);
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
        if (
          breachCheck &&
          typeof password === "string" &&
          // A shorter one better-auth rejects with its own error.
          password.length >= MIN_PASSWORD_LENGTH &&
          (await isBreachedPassword(password, breachCheck.fetch, breachCheck.onError))
        ) {
          throw new APIError("BAD_REQUEST", {
            code: PASSWORD_COMPROMISED,
            message: "This password appears in known data breaches. Choose a different one.",
          });
        }
        if (profile) return { context: { body: profile } };
      }),
      after: createAuthMiddleware(async (ctx) => {
        const email = signInEmail(ctx);
        // A correct password (with or without a pending second factor) clears the counter.
        if (ctx.context.returned instanceof Error) return;
        if (email) {
          const hash = ctx.request && deviceAttempts.get(ctx.request);
          if (hash)
            await db
              .update(knownDevices)
              .set({ failures: 0, lockedUntil: null })
              .where(eq(knownDevices.tokenHash, hash));
          else await clearSignInAttempts(db, email);
        }
        const userId = ctx.context.session?.user.id;
        if (
          userId &&
          ["/change-password", "/revoke-sessions", "/revoke-other-sessions"].includes(ctx.path)
        )
          await db.delete(knownDevices).where(eq(knownDevices.userId, userId));
      }),
    },
    user: {
      additionalFields: {
        // Never settable from a request: decided by the sign-up hook below.
        instanceRole: { type: "string", required: false, input: false, defaultValue: "member" },
      },
    },
    databaseHooks: {
      session: {
        delete: {
          after: async (session, ctx) => {
            if (ctx?.path === "/revoke-session")
              await db.delete(knownDevices).where(eq(knownDevices.sessionId, session.id));
          },
        },
        create: {
          // Every way to a session (password sign-in, the second-factor steps, a trusted
          // device, sign-up) creates it through here, so a disabled account can't get one,
          // whichever route is used (ADR 0024). Runs after the password was checked, so the
          // message is only seen by someone who knows it.
          before: async (session) => {
            const [user] = await db
              .select({ disabledAt: users.disabledAt })
              .from(users)
              .where(eq(users.id, session.userId));
            if (user?.disabledAt) {
              throw new APIError("FORBIDDEN", {
                code: ACCOUNT_DISABLED,
                message: "This account has been disabled. Ask the administrator.",
              });
            }
          },
          // Closes the race with a concurrent disable (the check above and the insert are not
          // one transaction) and cleans up stale sessions, which better-auth never does.
          after: async (session) => {
            if (session && (await settleNewSession(db, session))) {
              throw new APIError("FORBIDDEN", {
                code: ACCOUNT_DISABLED,
                message: "This account has been disabled. Ask the administrator.",
              });
            }
          },
        },
      },
      user: {
        create: {
          before: async (user, ctx) => {
            const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(users);
            if (n === 0) {
              const supplied = ctx?.body?.setupToken;
              if (
                !setupToken ||
                typeof supplied !== "string" ||
                !timingSafeEqual(
                  Buffer.from(hashToken(supplied)),
                  Buffer.from(hashToken(setupToken)),
                )
              ) {
                throw new APIError("FORBIDDEN", {
                  code: "INVALID_SETUP_TOKEN",
                  message: "Invalid setup token.",
                });
              }
              // Two simultaneous first sign-ups both get here; the unique index
              // `users_one_instance_owner` lets only one of the inserts through.
              return { data: { ...user, instanceRole: "owner" } };
            }
            const open = invitation && (await findOpenInvitation(db, invitation));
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
