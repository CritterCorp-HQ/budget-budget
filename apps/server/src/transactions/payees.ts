import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { payees } from "../db/schema.ts";

/** A database handle inside `db.transaction(...)`. */
export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** Finds or creates the payee of the budget with this name, ignoring case. */
export async function payeeByName(client: Database | Tx, workspaceId: string, name: string) {
  const find = async () => {
    const [row] = await client
      .select({ id: payees.id })
      .from(payees)
      .where(and(eq(payees.workspaceId, workspaceId), sql`lower(${payees.name}) = lower(${name})`));
    return row?.id;
  };
  const existing = await find();
  if (existing) return existing;
  const [created] = await client
    .insert(payees)
    .values({ workspaceId, name })
    .onConflictDoNothing()
    .returning({ id: payees.id });
  // Lost a race with a concurrent entry of the same new payee: it exists now.
  return created?.id ?? (await find());
}
