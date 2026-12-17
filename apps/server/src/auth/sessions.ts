/**
 * Sessions (ADR 0024): lifetime rules and what users and the instance owner may do with them.
 *
 * better-auth stores sessions in `sessions` and identifies them by a secret `token` (the cookie).
 * The token never leaves the server: lists show the row's `id`, an opaque identifier that is
 * useless for authentication, and every action on a session is scoped to the signed-in user in
 * the same SQL statement, so no id of someone else's session can be listed or revoked.
 */
import { and, desc, eq, like, lt, ne, or, sql } from "drizzle-orm";
import { type Database, executedRows } from "../db/client.ts";
import { knownDevices, sessions, users, verifications } from "../db/schema.ts";

/** A session that wasn't used for this long expires (sliding window, better-auth `expiresIn`). */
export const SESSION_IDLE_SECONDS = 7 * 24 * 60 * 60;
/** How often better-auth extends the sliding window and stores "last active" (`updateAge`). */
export const SESSION_REFRESH_SECONDS = 60 * 60;
/** No session lives longer than this, however busy: a stolen cookie can't be kept alive forever. */
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

/** Whether a session created at `createdAt` has outlived {@link SESSION_MAX_AGE_SECONDS}. */
export const isSessionTooOld = (createdAt: Date, now = Date.now()) =>
  now - createdAt.getTime() > SESSION_MAX_AGE_SECONDS * 1000;

/**
 * Whether a session that better-auth accepted must not be honoured: its account is disabled (or
 * gone) or it outlived the maximum age. Such a session row is deleted. Reads the account from the
 * database, so there is no cache window.
 */
export async function discardIfDead(
  db: Database,
  session: { session: { id: string; createdAt: Date | string }; user: { id: string } },
): Promise<boolean> {
  const [account] = await db
    .select({ disabledAt: users.disabledAt })
    .from(users)
    .where(eq(users.id, session.user.id));
  const dead =
    !account || account.disabledAt !== null || isSessionTooOld(new Date(session.session.createdAt));
  if (dead) await db.delete(sessions).where(eq(sessions.id, session.session.id));
  return dead;
}

export interface SessionSummary {
  /** Opaque id of the row; not the token. */
  id: string;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: Date;
  lastActiveAt: Date;
  /** The session the request itself uses. */
  current: boolean;
}

const stillValid = sql`${sessions.expiresAt} > now()
  and ${sessions.createdAt} > now() - make_interval(secs => ${SESSION_MAX_AGE_SECONDS})`;

/** The user's own live sessions, most recently used first. Never contains a token. */
export async function listSessions(
  db: Database,
  userId: string,
  currentSessionId: string,
): Promise<SessionSummary[]> {
  const rows = await db
    .select({
      id: sessions.id,
      userAgent: sessions.userAgent,
      ipAddress: sessions.ipAddress,
      createdAt: sessions.createdAt,
      lastActiveAt: sessions.updatedAt,
    })
    .from(sessions)
    .where(and(eq(sessions.userId, userId), stillValid))
    .orderBy(desc(sessions.updatedAt));
  return rows.map((row) => ({
    ...row,
    userAgent: row.userAgent || null,
    ipAddress: row.ipAddress || null,
    current: row.id === currentSessionId,
  }));
}

/** Ends one of the user's sessions. False when it isn't theirs (or doesn't exist). */
export async function revokeSession(
  db: Database,
  userId: string,
  sessionId: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const deleted = await tx
      .delete(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)))
      .returning({ id: sessions.id });
    await tx
      .delete(knownDevices)
      .where(and(eq(knownDevices.userId, userId), eq(knownDevices.sessionId, sessionId)));
    return deleted.length > 0;
  });
}

/** Ends every session of the user except the current one; returns how many were ended. */
export async function revokeOtherSessions(
  db: Database,
  userId: string,
  currentSessionId: string,
): Promise<number> {
  return db.transaction(async (tx) => {
    const deleted = await tx
      .delete(sessions)
      .where(and(eq(sessions.userId, userId), ne(sessions.id, currentSessionId)))
      .returning({ id: sessions.id });
    await tx
      .delete(knownDevices)
      .where(and(eq(knownDevices.userId, userId), ne(knownDevices.sessionId, currentSessionId)));
    return deleted.length;
  });
}

/**
 * Runs right after a session row was created. If the account was disabled in the meantime (a
 * sign-in racing with the disable transaction) the session is removed again; returns whether it
 * was. The read takes a row lock (`for share`), which waits for a disable that is still
 * committing, so either that transaction saw this session and deleted it, or this check sees the
 * account as disabled. Also removes the user's stale sessions (better-auth never does).
 */
export async function settleNewSession(
  db: Database,
  session: { id: string; userId: string },
): Promise<boolean> {
  const disabled = await db.transaction(async (tx) => {
    const result = await tx.execute(
      sql`select disabled_at as "disabledAt" from users where id = ${session.userId} for share`,
    );
    const [row] = executedRows(result) as { disabledAt: unknown }[];
    if (row?.disabledAt) {
      await tx.delete(sessions).where(eq(sessions.id, session.id));
      return true;
    }
    return false;
  });
  // Housekeeping must never fail a sign-in.
  if (!disabled) await purgeStaleSessions(db, session.userId).catch(() => undefined);
  return disabled;
}

/** Removes sessions that can't be used any more (expired or past the maximum age). */
export async function purgeStaleSessions(db: Pick<Database, "delete">, userId: string) {
  await db
    .delete(sessions)
    .where(
      and(
        eq(sessions.userId, userId),
        or(
          lt(sessions.expiresAt, sql`now()`),
          lt(sessions.createdAt, sql`now() - make_interval(secs => ${SESSION_MAX_AGE_SECONDS})`),
        ),
      ),
    );
}

/**
 * Ends everything that lets someone continue as this user: all sessions, pending second-factor
 * challenges and "trusted device" records (those would skip the second step later).
 */
export async function endAllAccess(db: Pick<Database, "delete">, userId: string) {
  await db.delete(sessions).where(eq(sessions.userId, userId));
  await db.delete(knownDevices).where(eq(knownDevices.userId, userId));
  await db
    .delete(verifications)
    .where(
      and(
        eq(verifications.value, userId),
        or(
          like(verifications.identifier, "trust-device-%"),
          like(verifications.identifier, "2fa-%"),
        ),
      ),
    );
}
