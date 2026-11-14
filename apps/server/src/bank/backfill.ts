/**
 * Idempotent data fix at startup (docs/integrations/enable-banking.md#readable-bank-texts):
 * transactions imported before readable bank texts carry the whole remittance text as memo. Rows
 * whose memo still equals exactly that text (the user did not edit it) get the readable purpose
 * instead. No marker is stored: once a row is updated its memo no longer equals the old text, so
 * a second run finds nothing to do.
 */
import { and, asc, eq, gt, isNotNull } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { transactions } from "../db/schema.ts";
import type { Transaction } from "../integrations/enable-banking/types.ts";
import { legacyMemo, readableMemo } from "./mapping.ts";

const BATCH_SIZE = 500;

/** Returns how many transactions changed. */
export async function backfillReadableMemos(db: Database): Promise<number> {
  let changed = 0;
  let after = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const batch = await db
      .select({ id: transactions.id, memo: transactions.memo, importData: transactions.importData })
      .from(transactions)
      .where(and(isNotNull(transactions.importData), gt(transactions.id, after)))
      .orderBy(asc(transactions.id))
      .limit(BATCH_SIZE);
    const last = batch.at(-1);
    if (!last) return changed;
    after = last.id;

    const updates: { id: string; memo: string | null }[] = [];
    for (const row of batch) {
      const raw = row.importData as Transaction;
      const old = legacyMemo(raw);
      const readable = readableMemo(raw);
      if ((row.memo ?? null) === old && readable !== old)
        updates.push({ id: row.id, memo: readable });
    }
    if (updates.length > 0) {
      await db.transaction(async (tx) => {
        for (const { id, memo } of updates) {
          await tx.update(transactions).set({ memo }).where(eq(transactions.id, id));
        }
      });
      changed += updates.length;
    }
  }
}
