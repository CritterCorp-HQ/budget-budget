/**
 * User management for the instance owner (ADR 0024): list, disable / re-enable, delete.
 *
 * Invariants, each enforced in the SQL statement or transaction that changes data (so concurrent
 * requests can't get around them):
 * - the instance owner is never disabled or deleted (`instance_role <> 'owner'` in the WHERE
 *   clause, on top of the check), so there is always exactly one;
 * - a workspace never loses its last owner and is never handed to anybody: a user who is the last
 *   owner of a workspace that has other members can't be deleted; a workspace where they are the only
 *   member is deleted with them, but only when the caller says so explicitly.
 */
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { type Database, executedRows } from "../db/client.ts";
import {
  invitations,
  sessions,
  signInAttempts,
  users,
  workspaceMembers,
  workspaces,
} from "../db/schema.ts";
import { endAllAccess } from "./sessions.ts";

export interface UserSummary {
  id: string;
  name: string;
  email: string;
  instanceRole: "owner" | "member";
  twoFactorEnabled: boolean;
  createdAt: Date;
  /** Set while the account is disabled. */
  disabledAt: Date | null;
  lastActiveAt: Date | null;
  workspaces: {
    name: string;
    role: "owner" | "editor" | "viewer";
    members: number;
    owners: number;
  }[];
}

const memberCount = sql<number>`(select count(*)::int from ${workspaceMembers} m
  where m.workspace_id = ${workspaces.id})`;
const ownerCount = sql<number>`(select count(*)::int from ${workspaceMembers} m
  where m.workspace_id = ${workspaces.id} and m.role = 'owner')`;

export async function listUsers(db: Database): Promise<UserSummary[]> {
  const rows = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      instanceRole: users.instanceRole,
      twoFactorEnabled: users.twoFactorEnabled,
      createdAt: users.createdAt,
      disabledAt: users.disabledAt,
    })
    .from(users)
    .orderBy(asc(users.createdAt), asc(users.email));

  const lastActive = await db
    .select({ userId: sessions.userId, at: sql<string>`max(${sessions.updatedAt})` })
    .from(sessions)
    .groupBy(sessions.userId);

  const memberships = await db
    .select({
      userId: workspaceMembers.userId,
      name: workspaces.name,
      role: workspaceMembers.role,
      members: memberCount,
      owners: ownerCount,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .orderBy(asc(workspaces.createdAt));

  return rows.map((user) => {
    const at = lastActive.find((l) => l.userId === user.id)?.at;
    return {
      ...user,
      lastActiveAt: at ? new Date(at) : null,
      workspaces: memberships
        .filter((m) => m.userId === user.id)
        .map(({ userId: _, ...workspace }) => workspace),
    };
  });
}

export type DisableResult = "ok" | "not_found" | "instance_owner";

/** Locks the user row; everything else happens under that lock. */
async function lockUser(tx: Pick<Database, "execute">, id: string) {
  const result = await tx.execute(
    sql`select email, instance_role as "instanceRole" from users where id = ${id} for update`,
  );
  const [row] = executedRows(result) as { email: string; instanceRole: string }[];
  return row;
}

/**
 * Disables the account: no more sign-in, all sessions and second-factor state gone at once, open
 * invitations created by the user revoked (they would otherwise stay a way in). Idempotent.
 * Memberships and data stay, so {@link enableUser} restores the account as it was.
 */
export async function disableUser(db: Database, id: string): Promise<DisableResult> {
  return db.transaction(async (tx) => {
    const user = await lockUser(tx, id);
    if (!user) return "not_found";
    if (user.instanceRole === "owner") return "instance_owner";
    await tx
      .update(users)
      .set({ disabledAt: sql`coalesce(${users.disabledAt}, now())` })
      .where(and(eq(users.id, id), sql`${users.instanceRole} <> 'owner'`));
    await endAllAccess(tx, id);
    await tx
      .delete(invitations)
      .where(and(eq(invitations.createdBy, id), isNull(invitations.acceptedAt)));
    return "ok";
  });
}

/** Re-enables the account. The user signs in again; sessions are never revived. */
export async function enableUser(db: Database, id: string): Promise<"ok" | "not_found"> {
  return db.transaction(async (tx) => {
    const user = await lockUser(tx, id);
    if (!user) return "not_found";
    await tx.update(users).set({ disabledAt: null }).where(eq(users.id, id));
    // A session that slipped in while the account was disabled must not come back to life.
    await endAllAccess(tx, id);
    return "ok";
  });
}

export interface OwnedWorkspace {
  id: string;
  name: string;
  members: number;
}

export type DeleteResult =
  | { status: "ok"; deletedWorkspaces: number }
  | { status: "not_found" | "instance_owner" }
  /** Last owner of workspaces that have other members: ownership has to be handed over first. */
  | { status: "owns_shared_workspaces"; workspaces: OwnedWorkspace[] }
  /** Only member (hence owner) of workspaces that would be deleted: needs `deleteOwnWorkspaces`. */
  | { status: "owns_workspaces"; workspaces: OwnedWorkspace[] };

/**
 * Deletes the account with its sessions, second factor, memberships and invitations.
 * Workspaces the user alone owns and is alone in go with them if `deleteOwnWorkspaces` is set;
 * workspaces with other members where this is the last owner block the deletion.
 */
export async function deleteUser(
  db: Database,
  id: string,
  { deleteOwnWorkspaces }: { deleteOwnWorkspaces: boolean },
): Promise<DeleteResult> {
  return db.transaction(async (tx) => {
    const user = await lockUser(tx, id);
    if (!user) return { status: "not_found" };
    if (user.instanceRole === "owner") return { status: "instance_owner" };

    // Lock the workspaces this user owns (in id order, like every other writer) before counting:
    // a concurrent invitation or role change on them waits, so the counts below stay true.
    const owned = await tx
      .select({ id: workspaceMembers.workspaceId })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.userId, id), eq(workspaceMembers.role, "owner")));
    const ownedIds = owned.map((o) => o.id).sort();
    if (ownedIds.length > 0) {
      await tx.execute(
        sql`select id from workspaces where id in (${sql.join(
          ownedIds.map((b) => sql`${b}`),
          sql`, `,
        )}) order by id for update`,
      );
    }
    const stats =
      ownedIds.length === 0
        ? []
        : await tx
            .select({
              id: workspaces.id,
              name: workspaces.name,
              members: memberCount,
              owners: ownerCount,
            })
            .from(workspaces)
            .where(inArray(workspaces.id, ownedIds))
            .orderBy(asc(workspaces.createdAt));
    const lastOwnerOf = stats.filter((b) => b.owners <= 1);
    const shared = lastOwnerOf.filter((b) => b.members > 1);
    const alone = lastOwnerOf.filter((b) => b.members <= 1);
    const describeWorkspaces = (list: typeof stats): OwnedWorkspace[] =>
      list.map(({ id, name, members }) => ({ id, name, members }));
    if (shared.length > 0) {
      return { status: "owns_shared_workspaces", workspaces: describeWorkspaces(shared) };
    }
    if (alone.length > 0 && !deleteOwnWorkspaces) {
      return { status: "owns_workspaces", workspaces: describeWorkspaces(alone) };
    }

    if (alone.length > 0) {
      await tx.delete(workspaces).where(
        inArray(
          workspaces.id,
          alone.map((b) => b.id),
        ),
      );
    }
    const deleted = await tx
      .delete(users)
      .where(and(eq(users.id, id), sql`${users.instanceRole} <> 'owner'`))
      .returning({ id: users.id });
    if (deleted.length === 0) return { status: "not_found" };
    await tx.delete(signInAttempts).where(eq(signInAttempts.email, user.email.toLowerCase()));
    return { status: "ok", deletedWorkspaces: alone.length };
  });
}
