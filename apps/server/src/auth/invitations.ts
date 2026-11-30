/**
 * Invitations: one-time, expiring links that add a person to a budget. The link carries a
 * random token; only its SHA-256 is stored, so a database leak doesn't leak usable links.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { budgetMembers, budgets, invitations, users } from "../db/schema.ts";

export const INVITATION_TTL_DAYS = 7;

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function newInvitationToken() {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: hashToken(token) };
}

/** The invitation behind a token if it is unused and not expired. */
export async function findOpenInvitation(db: Pick<Database, "select">, token: string) {
  const [row] = await db
    .select({
      id: invitations.id,
      budgetId: invitations.budgetId,
      budgetName: budgets.name,
      role: invitations.role,
      email: invitations.email,
      expiresAt: invitations.expiresAt,
      inviterName: users.name,
    })
    .from(invitations)
    .innerJoin(budgets, eq(budgets.id, invitations.budgetId))
    .innerJoin(users, eq(users.id, invitations.createdBy))
    .where(
      and(
        eq(invitations.tokenHash, hashToken(token)),
        isNull(invitations.acceptedAt),
        gt(invitations.expiresAt, sql`now()`),
      ),
    );
  return row;
}

export type AcceptResult =
  | { ok: true; budgetId: string }
  | { ok: false; reason: "invalid" | "email_mismatch" };

/**
 * Consumes the invitation for `user` and makes them a member. The claim is a single
 * conditional UPDATE, so a token works exactly once even if used concurrently.
 * Someone who already is a member keeps the higher of both roles.
 */
export async function acceptInvitation(
  db: Database,
  user: { id: string; email: string },
  token: string,
): Promise<AcceptResult> {
  return db.transaction(async (tx) => {
    const open = await findOpenInvitation(tx, token);
    if (!open) return { ok: false, reason: "invalid" };
    if (open.email && open.email.toLowerCase() !== user.email.toLowerCase()) {
      return { ok: false, reason: "email_mismatch" };
    }
    const claimed = await tx
      .update(invitations)
      .set({ acceptedAt: sql`now()`, acceptedBy: user.id })
      .where(and(eq(invitations.id, open.id), isNull(invitations.acceptedAt)))
      .returning({ id: invitations.id });
    if (claimed.length === 0) return { ok: false, reason: "invalid" };

    await tx
      .insert(budgetMembers)
      .values({ budgetId: open.budgetId, userId: user.id, role: open.role })
      .onConflictDoUpdate({
        target: [budgetMembers.budgetId, budgetMembers.userId],
        // owner > editor > viewer; enum order in PostgreSQL is declaration order (owner first).
        set: { role: sql`least(${budgetMembers.role}, excluded.role)` },
      });
    return { ok: true, budgetId: open.budgetId };
  });
}
