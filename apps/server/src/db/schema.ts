/**
 * Database schema. Conventions (see docs/platform.md#conventions):
 * - Everything a user can see belongs to exactly one workspace.
 * - Platform tables (users, auth, workspaces, invitations) come first, domain tables after them.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const id = () => uuid().primaryKey().default(sql`gen_random_uuid()`);
const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

// --- Users & sharing ---------------------------------------------------------

/** `owner` administers the whole installation (system page, updates); there is exactly one. */
export const instanceRole = pgEnum("instance_role", ["owner", "member"]);

/**
 * Matches better-auth's core `user` model (ADR 0007) plus `instanceRole`. The first
 * account created on a fresh installation becomes the instance owner; the partial
 * unique index makes "exactly one owner" race-safe at the database level.
 */
export const users = pgTable(
  "users",
  {
    id: text().primaryKey(),
    name: text().notNull(),
    email: text().notNull().unique(),
    emailVerified: boolean().notNull().default(false),
    image: text(),
    instanceRole: instanceRole().notNull().default("member"),
    /** better-auth's two-factor plugin (ADR 0021): true once a TOTP secret was verified. */
    twoFactorEnabled: boolean().notNull().default(false),
    /**
     * Set when the instance owner disabled the account (ADR 0024): no sign-in, no valid session.
     * Reversible; the data stays. `null` = active.
     */
    disabledAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("users_one_instance_owner")
      .on(t.instanceRole)
      .where(sql`${t.instanceRole} = 'owner'`),
  ],
);

// better-auth's session, account (login methods, incl. the password hash) and verification tables.
export const sessions = pgTable(
  "sessions",
  {
    id: text().primaryKey(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    token: text().notNull().unique(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    ipAddress: text(),
    userAgent: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.userId)],
);

/** Login methods of a user (better-auth calls this "account"; ours are money accounts). */
export const authAccounts = pgTable(
  "auth_accounts",
  {
    id: text().primaryKey(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The user's id at the provider; for email + password this is the user id itself. */
    accountId: text().notNull(),
    /** `credential` for email + password, later the OIDC provider's id. */
    providerId: text().notNull(),
    accessToken: text(),
    refreshToken: text(),
    idToken: text(),
    accessTokenExpiresAt: timestamp({ withTimezone: true }),
    refreshTokenExpiresAt: timestamp({ withTimezone: true }),
    scope: text(),
    /** scrypt hash, never the password. */
    password: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.userId)],
);

export const verifications = pgTable(
  "verifications",
  {
    id: text().primaryKey(),
    identifier: text().notNull(),
    value: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.identifier)],
);

/**
 * TOTP secret and backup codes of a user (better-auth `twoFactor` plugin, ADR 0021). Both are
 * stored encrypted with `APP_SECRET`. A row with `verified = false` is a setup in progress; sign-in
 * only asks for the second factor once the user's `two_factor_enabled` is true.
 */
export const twoFactors = pgTable(
  "two_factors",
  {
    id: text().primaryKey(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    secret: text().notNull(),
    backupCodes: text().notNull(),
    verified: boolean().notNull().default(true),
    failedVerificationCount: integer().notNull().default(0),
    lockedUntil: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.userId)],
);

// Session id identifies the issuing login for remote revocation. Recognition survives logout.
export const knownDevices = pgTable(
  "known_devices",
  {
    tokenHash: text().primaryKey(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sessionId: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    failures: integer().notNull().default(0),
    lockedUntil: timestamp({ withTimezone: true }),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.userId)],
);

/**
 * Wrong-password counter per account (ADR 0023), keyed by the lower-cased sign-in email — also
 * for emails without an account, so unknown and known emails behave the same. Not a foreign key
 * for that reason. Rows are removed on a successful sign-in.
 */
export const signInAttempts = pgTable("sign_in_attempts", {
  email: text().primaryKey(),
  failures: integer().notNull().default(0),
  lockedUntil: timestamp({ withTimezone: true }),
  updatedAt: updatedAt(),
});

export const workspaces = pgTable("workspaces", {
  id: id(),
  name: text().notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const memberRole = pgEnum("member_role", ["owner", "editor", "viewer"]);

export const workspaceMembers = pgTable(
  "workspace_members",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: memberRole().notNull().default("editor"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] })],
);

/** One-time link that lets a person join a workspace (and sign up, once the instance is closed). */
export const invitations = pgTable(
  "invitations",
  {
    id: id(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    role: memberRole().notNull(),
    /** If set, only this address (case-insensitive) can accept. */
    email: text(),
    /** SHA-256 of the token in the link; the token itself is never stored. */
    tokenHash: text().notNull().unique(),
    createdBy: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    acceptedAt: timestamp({ withTimezone: true }),
    acceptedBy: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.workspaceId)],
);

// --- Domain ------------------------------------------------------------------
//
// The app's own tables go here; each one belongs to a workspace (`workspaceId`, cascade).
