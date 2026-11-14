/**
 * `/api/budgets/:budgetId/transactions` and `/payees`: transactions of all accounts of a budget
 * (docs/domain/data-model.md#transactions). Viewers read, editors write.
 *
 * Every id that arrives in a request (account, category, payee, transaction) is looked up
 * *within the budget* — an id of another budget is indistinguishable from one that doesn't exist.
 */
import { and, asc, desc, eq, ilike, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { authMiddleware, SessionEnv } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import { accounts, categories, ignoredImports, payees, transactions } from "../db/schema.ts";
import { calendarDate, minorUnits } from "../lib/schemas.ts";
import { jsonBody } from "../lib/validate.ts";
import { payeeByName, type Tx } from "./payees.ts";

const PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 500;

const payeeName = z.string().trim().min(1).max(200);
const memo = z.string().trim().max(1000);

const createTransaction = z
  .object({
    accountId: z.uuid(),
    date: calendarDate,
    amount: minorUnits,
    /** An existing payee, or a name (case-insensitive match, created if new). Not both. */
    payeeId: z.uuid().nullish(),
    payeeName: payeeName.nullish(),
    categoryId: z.uuid().nullish(),
    memo: memo.nullish(),
    cleared: z.boolean().default(false),
  })
  .refine((t) => !(t.payeeId && t.payeeName), "payeeId and payeeName are mutually exclusive");

const updateTransaction = z
  .object({
    accountId: z.uuid(),
    date: calendarDate,
    amount: minorUnits,
    payeeId: z.uuid().nullable(),
    payeeName: payeeName.nullable(),
    categoryId: z.uuid().nullable(),
    memo: memo.nullable(),
    cleared: z.boolean(),
  })
  .partial()
  .refine((t) => !(t.payeeId && t.payeeName), "payeeId and payeeName are mutually exclusive");

const approveTransactions = z.object({ ids: z.array(z.uuid()).min(1).max(500) });

const listQuery = z.object({
  accountId: z.uuid().optional(),
  review: z.enum(["true", "false"]).optional(),
  q: z.string().trim().max(200).optional(),
  cursor: z.string().max(300).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(PAGE_SIZE),
});

const cursorSchema = z.tuple([calendarDate, z.string().max(40), z.uuid()]);
const encodeCursor = (parts: z.infer<typeof cursorSchema>) =>
  Buffer.from(JSON.stringify(parts)).toString("base64url");
function decodeCursor(value: string) {
  try {
    return cursorSchema.safeParse(JSON.parse(Buffer.from(value, "base64url").toString()));
  } catch {
    return { success: false as const };
  }
}

const escapeLike = (text: string) => text.replace(/[\\%_]/g, "\\$&");

type Reference = "accountId" | "categoryId" | "payeeId" | "transactionId";

export function transactionRoutes({
  db,
  mw: { requireSession, requireBudgetRole },
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
}) {
  const notFound = { error: "not_found" as const };
  const invalidReference = (field: Reference) =>
    ({ error: "invalid_reference" as const, field }) as const;
  const uuid = z.uuid();

  const columns = {
    id: transactions.id,
    accountId: transactions.accountId,
    accountName: accounts.name,
    date: transactions.date,
    amount: transactions.amount,
    payeeId: transactions.payeeId,
    payeeName: payees.name,
    categoryId: transactions.categoryId,
    memo: transactions.memo,
    cleared: transactions.cleared,
    isTransfer: sql<boolean>`${transactions.transferTransactionId} is not null`,
    approved: transactions.approved,
    imported: sql<boolean>`${transactions.importId} is not null`,
  };
  const present = <T extends { memo: string | null }>({ memo, ...row }: T) => ({
    ...row,
    memo: memo ?? "",
  });

  const selectTransactions = (client: Database | Tx = db) =>
    client
      .select(columns)
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .leftJoin(payees, eq(payees.id, transactions.payeeId));

  async function getTransaction(client: Database | Tx, budgetId: string, id: string) {
    if (!uuid.safeParse(id).success) return undefined;
    const [row] = await selectTransactions(client).where(
      and(eq(accounts.budgetId, budgetId), eq(transactions.id, id)),
    );
    return row;
  }
  /** Like {@link getTransaction}, for a row that was just written. */
  async function mustGet(client: Database | Tx, budgetId: string, id: string) {
    const row = await getTransaction(client, budgetId, id);
    if (!row) throw new Error(`transaction ${id} vanished`);
    return present(row);
  }

  /** Reference checks shared by create and update. Returns the field that doesn't belong. */
  async function checkReferences(
    tx: Tx,
    budgetId: string,
    refs: { accountId: string; categoryId: string | null; payeeId: string | null },
  ): Promise<
    { ok: true; accountOnBudget: boolean; accountClosed: boolean } | { ok: false; field: Reference }
  > {
    const [account] = await tx
      .select({ onBudget: accounts.onBudget, closedAt: accounts.closedAt })
      .from(accounts)
      .where(and(eq(accounts.budgetId, budgetId), eq(accounts.id, refs.accountId)));
    if (!account) return { ok: false, field: "accountId" };
    if (refs.categoryId) {
      const [category] = await tx
        .select({ id: categories.id })
        .from(categories)
        .where(and(eq(categories.budgetId, budgetId), eq(categories.id, refs.categoryId)));
      if (!category) return { ok: false, field: "categoryId" };
    }
    if (refs.payeeId) {
      const [payee] = await tx
        .select({ id: payees.id })
        .from(payees)
        .where(and(eq(payees.budgetId, budgetId), eq(payees.id, refs.payeeId)));
      if (!payee) return { ok: false, field: "payeeId" };
    }
    return {
      ok: true,
      accountOnBudget: account.onBudget,
      accountClosed: account.closedAt !== null,
    };
  }

  /** Remembers the category for the payee's next entry. */
  async function rememberCategory(tx: Tx, payeeId: string | null, categoryId: string | null) {
    if (!payeeId || !categoryId) return;
    await tx.update(payees).set({ lastCategoryId: categoryId }).where(eq(payees.id, payeeId));
  }

  return new Hono<SessionEnv>()
    .use("*", requireSession)
    .get("/:budgetId/payees", requireBudgetRole("viewer"), async (c) => {
      const rows = await db
        .select({ id: payees.id, name: payees.name, lastCategoryId: payees.lastCategoryId })
        .from(payees)
        .where(eq(payees.budgetId, c.get("budget").id))
        .orderBy(asc(sql`lower(${payees.name})`));
      return c.json({ payees: rows });
    })
    .get("/:budgetId/transactions/review-count", requireBudgetRole("viewer"), async (c) => {
      const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(transactions)
        .innerJoin(accounts, eq(accounts.id, transactions.accountId))
        .where(and(eq(accounts.budgetId, c.get("budget").id), needsReview));
      return c.json({ count: row?.count ?? 0 });
    })
    .get("/:budgetId/transactions", requireBudgetRole("viewer"), async (c) => {
      const budgetId = c.get("budget").id;
      const query = listQuery.safeParse(c.req.query());
      if (!query.success) return c.json({ error: "invalid_request" as const }, 400);
      const { accountId, review, q, cursor, limit } = query.data;

      const conditions: (SQL | undefined)[] = [eq(accounts.budgetId, budgetId)];
      if (accountId) conditions.push(eq(accounts.id, accountId));
      if (review === "true") conditions.push(needsReview);
      if (q) {
        const pattern = `%${escapeLike(q)}%`;
        conditions.push(or(ilike(payees.name, pattern), ilike(transactions.memo, pattern)));
      }
      if (cursor) {
        const parsed = decodeCursor(cursor);
        if (!parsed.success) return c.json({ error: "invalid_request" as const }, 400);
        const [date, createdAt, id] = parsed.data;
        conditions.push(
          sql`(${transactions.date}, ${transactions.createdAt}, ${transactions.id}) < (${date}::date, ${createdAt}::timestamptz, ${id}::uuid)`,
        );
      }

      const rows = await db
        .select({ ...columns, createdAtKey: sql<string>`${transactions.createdAt}::text` })
        .from(transactions)
        .innerJoin(accounts, eq(accounts.id, transactions.accountId))
        .leftJoin(payees, eq(payees.id, transactions.payeeId))
        .where(and(...conditions))
        .orderBy(desc(transactions.date), desc(transactions.createdAt), desc(transactions.id))
        .limit(limit + 1);
      const page = rows.slice(0, limit);
      const last = rows.length > limit ? page.at(-1) : undefined;
      return c.json({
        transactions: page.map(({ createdAtKey: _key, ...row }) => present(row)),
        nextCursor: last ? encodeCursor([last.date, last.createdAtKey, last.id]) : null,
      });
    })
    .post(
      "/:budgetId/transactions",
      requireBudgetRole("editor"),
      jsonBody(createTransaction),
      async (c) => {
        const budgetId = c.get("budget").id;
        const input = c.req.valid("json");
        const result = await db.transaction(async (tx) => {
          const checked = await checkReferences(tx, budgetId, {
            accountId: input.accountId,
            categoryId: input.categoryId ?? null,
            payeeId: input.payeeId ?? null,
          });
          if (!checked.ok)
            return { failure: invalidReference(checked.field), status: 400 as const };
          if (checked.accountClosed) {
            return { failure: { error: "account_closed" as const }, status: 409 as const };
          }
          if (input.categoryId && !checked.accountOnBudget) {
            return { failure: { error: "category_not_allowed" as const }, status: 400 as const };
          }
          const payeeId = input.payeeName
            ? ((await payeeByName(tx, budgetId, input.payeeName)) ?? null)
            : (input.payeeId ?? null);
          const [created] = await tx
            .insert(transactions)
            .values({
              accountId: input.accountId,
              date: input.date,
              amount: input.amount,
              payeeId,
              categoryId: input.categoryId ?? null,
              memo: input.memo || null,
              cleared: input.cleared ? "cleared" : "uncleared",
            })
            .returning({ id: transactions.id });
          if (!created) throw new Error("transaction insert returned nothing");
          await rememberCategory(tx, payeeId, input.categoryId ?? null);
          return { transaction: await mustGet(tx, budgetId, created.id) };
        });
        if ("failure" in result) return c.json(result.failure, result.status);
        return c.json(result.transaction, 201);
      },
    )
    .patch(
      "/:budgetId/transactions/:transactionId",
      requireBudgetRole("editor"),
      jsonBody(updateTransaction),
      async (c) => {
        const budgetId = c.get("budget").id;
        const input = c.req.valid("json");
        const result = await db.transaction(async (tx) => {
          const existing = await getTransaction(tx, budgetId, c.req.param("transactionId"));
          if (!existing) return { failure: notFound, status: 404 as const };
          const accountId = input.accountId ?? existing.accountId;
          const categoryId =
            input.categoryId !== undefined ? input.categoryId : existing.categoryId;
          const payeeId =
            input.payeeName !== undefined && input.payeeName !== null
              ? ((await payeeByName(tx, budgetId, input.payeeName)) ?? null)
              : input.payeeId !== undefined
                ? input.payeeId
                : existing.payeeId;
          const checked = await checkReferences(tx, budgetId, { accountId, categoryId, payeeId });
          if (!checked.ok)
            return { failure: invalidReference(checked.field), status: 400 as const };
          if (input.accountId && input.accountId !== existing.accountId && checked.accountClosed) {
            return { failure: { error: "account_closed" as const }, status: 409 as const };
          }
          if (categoryId && !checked.accountOnBudget) {
            return { failure: { error: "category_not_allowed" as const }, status: 400 as const };
          }
          await tx
            .update(transactions)
            .set({
              accountId,
              categoryId,
              payeeId,
              ...(input.date !== undefined && { date: input.date }),
              ...(input.amount !== undefined && { amount: input.amount }),
              ...(input.memo !== undefined && { memo: input.memo || null }),
              // Any edit by the user confirms an imported transaction (ADR 0011).
              approved: true,
              // "reconciled" is only ever set by reconciliation (M3) and is not toggled here.
              ...(input.cleared !== undefined &&
                existing.cleared !== "reconciled" && {
                  cleared: input.cleared ? "cleared" : "uncleared",
                }),
            })
            .where(eq(transactions.id, existing.id));
          await rememberCategory(tx, payeeId, categoryId);
          return { transaction: await mustGet(tx, budgetId, existing.id) };
        });
        if ("failure" in result) return c.json(result.failure, result.status);
        return c.json(result.transaction);
      },
    )
    .post(
      "/:budgetId/transactions/approve",
      requireBudgetRole("editor"),
      jsonBody(approveTransactions),
      async (c) => {
        const budgetId = c.get("budget").id;
        const ids = [...new Set(c.req.valid("json").ids)];
        const result = await db.transaction(async (tx) => {
          const owned = await tx
            .select({ id: transactions.id })
            .from(transactions)
            .innerJoin(accounts, eq(accounts.id, transactions.accountId))
            .where(and(eq(accounts.budgetId, budgetId), inArray(transactions.id, ids)));
          if (owned.length !== ids.length) return undefined;
          await tx
            .update(transactions)
            .set({ approved: true })
            .where(inArray(transactions.id, ids));
          return ids.length;
        });
        if (result === undefined) return c.json(invalidReference("transactionId"), 400);
        return c.json({ approved: result });
      },
    )
    .delete("/:budgetId/transactions/:transactionId", requireBudgetRole("editor"), async (c) => {
      const budgetId = c.get("budget").id;
      const existing = await getTransaction(db, budgetId, c.req.param("transactionId"));
      if (!existing) return c.json(notFound, 404);
      await db.transaction(async (tx) => {
        const [row] = await tx
          .delete(transactions)
          .where(eq(transactions.id, existing.id))
          .returning({ accountId: transactions.accountId, importId: transactions.importId });
        // Remember deleted imports so the next sync's overlap window doesn't bring them back.
        if (row?.importId) {
          await tx
            .insert(ignoredImports)
            .values({ accountId: row.accountId, importId: row.importId })
            .onConflictDoNothing();
        }
      });
      return c.body(null, 204);
    });
}

/**
 * "To review" (ADR 0011): on-budget, not a transfer, and uncategorized or not yet approved.
 */
const needsReview = and(
  or(isNull(transactions.categoryId), eq(transactions.approved, false)),
  isNull(transactions.transferTransactionId),
  eq(accounts.onBudget, true),
);
