import { asc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { tags, transactionTags } from "../db/schema.ts";
import type { Tx } from "../transactions/payees.ts";

export interface TagRef {
  id: string;
  name: string;
  color: string;
}

/** The tags of the given transactions, sorted alphabetically, in one query. */
export async function loadTransactionTags(
  client: Database | Tx,
  transactionIds: readonly string[],
): Promise<Map<string, TagRef[]>> {
  const byTransaction = new Map<string, TagRef[]>();
  if (transactionIds.length === 0) return byTransaction;
  const rows = await client
    .select({
      transactionId: transactionTags.transactionId,
      id: tags.id,
      name: tags.name,
      color: tags.color,
    })
    .from(transactionTags)
    .innerJoin(tags, eq(tags.id, transactionTags.tagId))
    .where(inArray(transactionTags.transactionId, [...transactionIds]))
    .orderBy(asc(sql`lower(${tags.name})`), asc(tags.id));
  for (const { transactionId, ...tag } of rows) {
    const list = byTransaction.get(transactionId);
    if (list) list.push(tag);
    else byTransaction.set(transactionId, [tag]);
  }
  return byTransaction;
}
