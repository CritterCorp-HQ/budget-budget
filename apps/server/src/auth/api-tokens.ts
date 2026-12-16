/**
 * Personal API tokens (ADR 0027). A token is `bb_` + 32 random bytes (base64url); only its SHA-256
 * is stored, and the plain text is returned once, when it is created. Tokens are high-entropy, so
 * a fast hash is enough (no password-style stretching) and lookup is a plain unique-index hit.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import {
  apiTokens,
  apiTokenWorkspaces,
  users,
  workspaceMembers,
  workspaces,
} from "../db/schema.ts";

export type TokenScope = "read" | "write";

export const TOKEN_PREFIX = "bb_";
/** Shown in lists so a token can be recognised: `bb_` and the first characters of the secret. */
const DISPLAY_PREFIX_LENGTH = TOKEN_PREFIX.length + 6;
/** `last_used_at` is written at most this often per token, so reads don't turn into writes. */
const LAST_USED_RESOLUTION_MS = 60_000;

export const hashApiToken = (token: string) => createHash("sha256").update(token).digest("hex");

export interface ApiTokenContext {
  id: string;
  scope: TokenScope;
  /** Workspaces the token lists; the user's membership and role still apply on top. */
  workspaceIds: string[];
}

export interface ApiTokenUser {
  id: string;
  name: string;
  email: string;
  instanceRole: "owner" | "member";
  twoFactorEnabled: boolean;
}

/**
 * The user and token behind a bearer token, or `null` when it is unknown, revoked, expired or its
 * account is disabled. Everything is read from the database on every request.
 */
export async function resolveApiToken(
  db: Database,
  token: string,
  now = new Date(),
): Promise<{ user: ApiTokenUser; token: ApiTokenContext } | null> {
  if (!token.startsWith(TOKEN_PREFIX)) return null;
  const [row] = await db
    .select({
      id: apiTokens.id,
      scope: apiTokens.scope,
      expiresAt: apiTokens.expiresAt,
      revokedAt: apiTokens.revokedAt,
      lastUsedAt: apiTokens.lastUsedAt,
      userId: users.id,
      name: users.name,
      email: users.email,
      instanceRole: users.instanceRole,
      twoFactorEnabled: users.twoFactorEnabled,
      disabledAt: users.disabledAt,
    })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .where(eq(apiTokens.tokenHash, hashApiToken(token)));
  if (!row || row.revokedAt || row.disabledAt) return null;
  if (row.expiresAt && row.expiresAt.getTime() <= now.getTime()) return null;

  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > LAST_USED_RESOLUTION_MS) {
    await db.update(apiTokens).set({ lastUsedAt: now }).where(eq(apiTokens.id, row.id));
  }
  const granted = await db
    .select({ workspaceId: apiTokenWorkspaces.workspaceId })
    .from(apiTokenWorkspaces)
    .where(eq(apiTokenWorkspaces.tokenId, row.id));
  return {
    user: {
      id: row.userId,
      name: row.name,
      email: row.email,
      instanceRole: row.instanceRole,
      twoFactorEnabled: row.twoFactorEnabled,
    },
    token: { id: row.id, scope: row.scope, workspaceIds: granted.map((g) => g.workspaceId) },
  };
}

export interface ApiTokenSummary {
  id: string;
  name: string;
  prefix: string;
  scope: TokenScope;
  workspaces: { id: string; name: string }[];
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  createdAt: Date;
}

/** The user's tokens that are not revoked (expired ones stay listed), newest first. Never a hash. */
export async function listApiTokens(db: Database, userId: string): Promise<ApiTokenSummary[]> {
  const tokens = await db
    .select({
      id: apiTokens.id,
      name: apiTokens.name,
      prefix: apiTokens.prefix,
      scope: apiTokens.scope,
      expiresAt: apiTokens.expiresAt,
      lastUsedAt: apiTokens.lastUsedAt,
      createdAt: apiTokens.createdAt,
    })
    .from(apiTokens)
    .where(and(eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)))
    .orderBy(asc(apiTokens.createdAt));
  if (tokens.length === 0) return [];
  // Only workspaces the user is still a member of: a token never shows access that has ended.
  const grants = await db
    .select({ tokenId: apiTokenWorkspaces.tokenId, id: workspaces.id, name: workspaces.name })
    .from(apiTokenWorkspaces)
    .innerJoin(workspaces, eq(workspaces.id, apiTokenWorkspaces.workspaceId))
    .innerJoin(
      workspaceMembers,
      and(eq(workspaceMembers.workspaceId, workspaces.id), eq(workspaceMembers.userId, userId)),
    )
    .where(
      inArray(
        apiTokenWorkspaces.tokenId,
        tokens.map((t) => t.id),
      ),
    )
    .orderBy(asc(workspaces.name));
  return tokens
    .map((t) => ({
      ...t,
      workspaces: grants.filter((g) => g.tokenId === t.id).map(({ id, name }) => ({ id, name })),
    }))
    .reverse();
}

export type CreateTokenResult =
  | { status: "ok"; token: string; summary: ApiTokenSummary }
  | { status: "not_a_member" };

/** Creates a token for workspaces the user is a member of. The plain token is only in the result. */
export async function createApiToken(
  db: Database,
  userId: string,
  input: { name: string; scope: TokenScope; workspaceIds: string[]; expiresAt: Date | null },
): Promise<CreateTokenResult> {
  const workspaceIds = [...new Set(input.workspaceIds)];
  const memberships = await db
    .select({ workspaceId: workspaceMembers.workspaceId })
    .from(workspaceMembers)
    .where(
      and(eq(workspaceMembers.userId, userId), inArray(workspaceMembers.workspaceId, workspaceIds)),
    );
  if (memberships.length !== workspaceIds.length) return { status: "not_a_member" };

  const token = TOKEN_PREFIX + randomBytes(32).toString("base64url");
  const id = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(apiTokens)
      .values({
        userId,
        name: input.name,
        tokenHash: hashApiToken(token),
        prefix: token.slice(0, DISPLAY_PREFIX_LENGTH),
        scope: input.scope,
        expiresAt: input.expiresAt,
      })
      .returning({ id: apiTokens.id });
    if (!created) throw new Error("token insert returned no row");
    await tx
      .insert(apiTokenWorkspaces)
      .values(workspaceIds.map((workspaceId) => ({ tokenId: created.id, workspaceId })));
    return created.id;
  });
  const summary = (await listApiTokens(db, userId)).find((t) => t.id === id);
  if (!summary) throw new Error("created token not found");
  return { status: "ok", token, summary };
}

/** Revokes one of the user's own tokens; `false` when it is not theirs or already revoked. */
export async function revokeApiToken(db: Database, userId: string, id: string): Promise<boolean> {
  const rows = await db
    .update(apiTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiTokens.id, id), eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)))
    .returning({ id: apiTokens.id });
  return rows.length > 0;
}
