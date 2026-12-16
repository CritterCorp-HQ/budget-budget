/**
 * `GET /api/workspaces/:workspaceId/transactions/:transactionId/bank-details`: what the bank sent for an
 * imported transaction, parsed (docs/domain/data-model.md#transactions). Viewers read.
 */
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { authMiddleware, SessionEnv } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import { accounts, transactions } from "../db/schema.ts";
import type { Transaction } from "../integrations/enable-banking/types.ts";
import { parseRemittance, remittanceText } from "./remittance.ts";

const uuid = z.uuid();

const text = (value: string | null | undefined) => value?.replace(/\s+/g, " ").trim() || null;

export function bankDetailsRoutes({
  db,
  mw: { requireSession, requireWorkspaceRole },
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
}) {
  return new Hono<SessionEnv>()
    .use("*", requireSession)
    .get(
      "/:workspaceId/transactions/:transactionId/bank-details",
      requireWorkspaceRole("viewer"),
      async (c) => {
        const id = c.req.param("transactionId");
        if (!uuid.safeParse(id).success) return c.json({ error: "not_found" as const }, 404);
        const [row] = await db
          .select({ importData: transactions.importData })
          .from(transactions)
          .innerJoin(accounts, eq(accounts.id, transactions.accountId))
          .where(and(eq(accounts.workspaceId, c.get("workspace").id), eq(transactions.id, id)));
        if (!row?.importData) return c.json({ error: "not_found" as const }, 404);

        const raw = row.importData as Transaction;
        const outflow = raw.credit_debit_indicator === "DBIT";
        const parsed = parseRemittance(raw);
        const counterpartyIban = text((outflow ? raw.creditor_account : raw.debtor_account)?.iban);
        return c.json({
          purpose: parsed.purpose,
          // The references from the text; the counterparty's account from the bank's own field wins.
          details: {
            ...parsed.fields,
            ...(counterpartyIban && { iban: counterpartyIban }),
          },
          extra: parsed.extra,
          counterparty: {
            name: text((outflow ? raw.creditor : raw.debtor)?.name),
            iban: counterpartyIban,
          },
          original: remittanceText(raw),
        });
      },
    );
}
