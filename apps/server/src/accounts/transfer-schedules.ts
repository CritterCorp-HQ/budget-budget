/**
 * The scheduled transfers that pay into an account: the monthly payment of a loan (ADR 0029) and
 * the monthly savings of an investment account (ADR 0031) can be taken from them.
 */
import { and, eq, isNotNull, or, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { scheduledTransactions } from "../db/schema.ts";

/**
 * The schedules that move money into the account: all must be monthly (every month) for the
 * mode "from scheduled transactions" to be available.
 */
export async function incomingSchedules(
  db: Pick<Database, "select">,
  workspaceId: string,
  accountId: string,
) {
  const rows = await db
    .select({
      id: scheduledTransactions.id,
      nextDate: scheduledTransactions.nextDate,
      anchorDate: scheduledTransactions.anchorDate,
      unit: scheduledTransactions.frequencyUnit,
      interval: scheduledTransactions.frequencyInterval,
      amount: scheduledTransactions.amount,
    })
    .from(scheduledTransactions)
    .where(
      and(
        eq(scheduledTransactions.workspaceId, workspaceId),
        isNotNull(scheduledTransactions.transferAccountId),
        // Money flowing into the account: from another account (outflow there) or entered in the
        // account's own register (inflow here).
        or(
          and(
            eq(scheduledTransactions.transferAccountId, accountId),
            sql`${scheduledTransactions.amount} < 0`,
          ),
          and(
            eq(scheduledTransactions.accountId, accountId),
            sql`${scheduledTransactions.amount} > 0`,
          ),
        ),
      ),
    );
  const monthly = rows.filter((r) => r.unit === "month" && r.interval === 1);
  const first = [...monthly].sort((a, b) => a.nextDate.localeCompare(b.nextDate))[0];
  return {
    monthly: monthly.map((r) => ({
      id: r.id,
      amount: Math.abs(r.amount),
      nextDate: r.nextDate,
    })),
    /** Total per month, and the day of the one that comes first. */
    total: monthly.reduce((sum, r) => sum + Math.abs(r.amount), 0),
    day: first ? Number(first.anchorDate.slice(8, 10)) : null,
    /** Schedules that are not monthly: they make the mode unavailable. */
    otherCount: rows.length - monthly.length,
  };
}
