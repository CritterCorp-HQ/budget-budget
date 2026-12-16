/**
 * Debt categories (docs/adr/0020-debt-categories.md): lookups of the category <-> account links.
 * The rules themselves are the pure `resolveDebt` in `@budget-budget/core`; where they are applied
 * is listed in the ADR.
 */
import type { DebtLink } from "@budget-budget/core";
import { and, eq, isNotNull } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { accounts, categories } from "../db/schema.ts";

type Reader = Pick<Database, "select">;

export interface DebtLinkRow extends DebtLink {
  /** The linked account is closed: nothing can be transferred to it (ADR 0012). */
  closed: boolean;
}

/** All debt links of a budget (usually none or a handful). */
export async function loadDebtLinks(client: Reader, workspaceId: string): Promise<DebtLinkRow[]> {
  const rows = await client
    .select({
      categoryId: categories.id,
      accountId: accounts.id,
      closedAt: accounts.closedAt,
    })
    .from(categories)
    .innerJoin(accounts, eq(accounts.id, categories.debtAccountId))
    .where(and(eq(categories.workspaceId, workspaceId), isNotNull(categories.debtAccountId)));
  return rows.map(({ closedAt, ...link }) => ({ ...link, closed: closedAt !== null }));
}

/** The debt category linked to the account, if any. */
export async function debtCategoryOf(client: Reader, accountId: string): Promise<string | null> {
  const [row] = await client
    .select({ id: categories.id })
    .from(categories)
    .where(eq(categories.debtAccountId, accountId));
  return row?.id ?? null;
}
