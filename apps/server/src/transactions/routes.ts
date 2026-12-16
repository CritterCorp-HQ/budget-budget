/**
 * `/api/workspaces/:workspaceId/transactions` and `/payees`: transactions of all accounts of a budget
 * (docs/domain/data-model.md#transactions). Viewers read, editors write.
 *
 * Every id that arrives in a request (account, category, payee, transaction) is looked up
 * *within the budget* — an id of another budget is indistinguishable from one that doesn't exist.
 */
import { resolveDebt, transferCategoryAllowed, validateSplit } from "@budget-budget/core";
import { and, asc, desc, eq, ilike, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { Hono } from "hono";
import { z } from "zod";
import type { authMiddleware, SessionEnv } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import {
  accounts,
  categories,
  investmentReturnBookings,
  loanInterestBookings,
  payees,
  tags,
  transactionSplits,
  transactions,
  transactionTags,
} from "../db/schema.ts";
import { calendarDate, minorUnits } from "../lib/schemas.ts";
import { jsonBody } from "../lib/validate.ts";
import { loadTransactionTags } from "../tags/load.ts";
import { loadDebtLinks } from "./debt.ts";
import { payeeByName, type Tx } from "./payees.ts";
import {
  hasSplits,
  hasUncategorizedSplit,
  loadSplits,
  type ResolvedSplitLine,
  replaceSplits,
  resolveSplitLines,
} from "./splits.ts";
import {
  createTransfer,
  deleteTransaction,
  linkTransfer,
  loadAccount,
  TransferRejection,
  transferTarget,
  unlinkTransfer,
} from "./transfers.ts";

/** PostgreSQL's unique violation (SQLSTATE 23505), also when the driver wraps it as `cause`. */
function isUniqueViolation(error: unknown): boolean {
  const code = (e: unknown) => (e as { code?: unknown } | null)?.code;
  return code(error) === "23505" || code((error as { cause?: unknown } | null)?.cause) === "23505";
}

const PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 500;
const MAX_SPLIT_LINES = 50;
const MAX_TAG_FILTER = 50;

const payeeName = z.string().trim().min(1).max(200);
const memo = z.string().trim().max(1000);

/** One line of a split (ADR 0014). */
const splitLine = z
  .object({
    amount: minorUnits,
    categoryId: z.uuid().nullish(),
    memo: memo.nullish(),
    payeeId: z.uuid().nullish(),
    payeeName: payeeName.nullish(),
  })
  .refine((l) => !(l.payeeId && l.payeeName), "payeeId and payeeName are mutually exclusive");
const splitLines = z.array(splitLine).max(MAX_SPLIT_LINES);

const createTransaction = z
  .object({
    /**
     * Client-generated id (ADR 0030): a client that can't be sure a request arrived (offline
     * queue, lost response) repeats it with the same id and gets the transaction it created
     * instead of a second one. For a transfer it is the id of the half in `accountId`.
     */
    id: z.uuid().optional(),
    accountId: z.uuid(),
    date: calendarDate,
    amount: minorUnits,
    /** An existing payee, or a name (case-insensitive match, created if new). Not both. */
    payeeId: z.uuid().nullish(),
    payeeName: payeeName.nullish(),
    /** The other account of a transfer (ADR 0012); excludes a payee. */
    transferAccountId: z.uuid().nullish(),
    categoryId: z.uuid().nullish(),
    /** Several categories for one payment (ADR 0014); excludes `categoryId` and transfers. */
    splits: splitLines.nullish(),
    memo: memo.nullish(),
    cleared: z.boolean().default(false),
  })
  .refine((t) => !(t.payeeId && t.payeeName), "payeeId and payeeName are mutually exclusive")
  .refine((t) => !(t.transferAccountId && (t.payeeId || t.payeeName)), "a transfer has no payee");

const updateTransaction = z
  .object({
    accountId: z.uuid(),
    date: calendarDate,
    amount: minorUnits,
    payeeId: z.uuid().nullable(),
    payeeName: payeeName.nullable(),
    /** A uuid makes (or retargets) a transfer, null turns a transfer back into a transaction. */
    transferAccountId: z.uuid().nullable(),
    categoryId: z.uuid().nullable(),
    /** Lines make or replace a split, null or [] turns it back into a normal transaction. */
    splits: splitLines.nullable(),
    memo: memo.nullable(),
    /** `true` / `false` toggle cleared; the strings are explicit (the only way to unreconcile). */
    cleared: z.union([z.boolean(), z.enum(["uncleared", "cleared"])]),
    /** Needed to change a reconciled transaction's amount, date, account, transfer or state. */
    unlockReconciled: z.boolean(),
  })
  .partial()
  .refine((t) => !(t.payeeId && t.payeeName), "payeeId and payeeName are mutually exclusive")
  .refine((t) => !(t.transferAccountId && (t.payeeId || t.payeeName)), "a transfer has no payee");

const approveTransactions = z.object({ ids: z.array(z.uuid()).min(1).max(500) });

const listQuery = z.object({
  accountId: z.uuid().optional(),
  review: z.enum(["true", "false"]).optional(),
  q: z.string().trim().max(200).optional(),
  /** Comma-separated tag ids; a transaction matches with at least one of them. */
  tags: z
    .string()
    .max(MAX_TAG_FILTER * 37)
    .transform((value) => value.split(",").filter((id) => id !== ""))
    .pipe(z.array(z.uuid()).max(MAX_TAG_FILTER))
    .optional(),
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

// The other half of a transfer, and its account (joined, no denormalized column: ADR 0012).
const counterpart = alias(transactions, "counterpart");
const counterpartAccount = alias(accounts, "counterpart_account");

const escapeLike = (text: string) => text.replace(/[\\%_]/g, "\\$&");

type Reference = "accountId" | "categoryId" | "payeeId" | "transactionId";

export function transactionRoutes({
  db,
  mw: { requireAccess, requireWorkspaceRole },
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
}) {
  const notFound = { error: "not_found" as const };
  const invalidReference = (field: Reference) =>
    ({ error: "invalid_reference" as const, field }) as const;
  const uuid = z.uuid();
  const rejected = (error: unknown) => {
    if (error instanceof TransferRejection) return { failure: error.failure, status: error.status };
    throw error;
  };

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
    transferTransactionId: transactions.transferTransactionId,
    transferAccountId: counterpart.accountId,
    transferAccountName: counterpartAccount.name,
    approved: transactions.approved,
    fromSchedule: transactions.fromSchedule,
    pending: transactions.pending,
    imported: sql<boolean>`${transactions.importId} is not null`,
    /** An automatic interest booking of a loan account (ADR 0029). */
    interest: sql<boolean>`exists (select 1 from ${loanInterestBookings} where ${loanInterestBookings.transactionId} = ${transactions.id})`,
    /** An automatic return booking of an investment or savings account (ADR 0031). */
    returnBooking: sql<boolean>`exists (select 1 from ${investmentReturnBookings} where ${investmentReturnBookings.transactionId} = ${transactions.id})`,
  };
  const present = <T extends { memo: string | null }>({ memo, ...row }: T) => ({
    ...row,
    memo: memo ?? "",
  });
  /** Rows with their split lines (empty for a normal transaction) and tags, one query each. */
  async function withSplits<T extends { id: string; memo: string | null }>(
    client: Database | Tx,
    rows: T[],
  ) {
    const ids = rows.map((row) => row.id);
    const [lines, tagsById] = await Promise.all([
      loadSplits(client, ids),
      loadTransactionTags(client, ids),
    ]);
    return rows.map((row) => ({
      ...present(row),
      splits: lines.get(row.id) ?? [],
      tags: tagsById.get(row.id) ?? [],
    }));
  }

  const selectTransactions = (client: Database | Tx = db) =>
    client
      .select(columns)
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .leftJoin(payees, eq(payees.id, transactions.payeeId))
      .leftJoin(counterpart, eq(counterpart.id, transactions.transferTransactionId))
      .leftJoin(counterpartAccount, eq(counterpartAccount.id, counterpart.accountId));

  async function getTransaction(client: Database | Tx, workspaceId: string, id: string) {
    if (!uuid.safeParse(id).success) return undefined;
    const [row] = await selectTransactions(client).where(
      and(eq(accounts.workspaceId, workspaceId), eq(transactions.id, id)),
    );
    return row;
  }
  /** Like {@link getTransaction}, for a row that was just written. */
  async function mustGet(client: Database | Tx, workspaceId: string, id: string) {
    const row = await getTransaction(client, workspaceId, id);
    if (!row) throw new Error(`transaction ${id} vanished`);
    const [presented] = await withSplits(client, [row]);
    if (!presented) throw new Error(`transaction ${id} vanished`);
    return presented;
  }

  /**
   * What a client-generated id (ADR 0030) already stands for: the transaction itself (a replay)
   * if it is in this budget, a conflict if it is in another one, `undefined` if the id is new.
   */
  async function replayOf(tx: Tx, workspaceId: string, id: string) {
    const [existing] = await tx
      .select({ workspaceId: accounts.workspaceId })
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .where(eq(transactions.id, id));
    if (!existing) return undefined;
    if (existing.workspaceId !== workspaceId) {
      return { failure: { error: "id_conflict" as const }, status: 409 as const };
    }
    return { transaction: await mustGet(tx, workspaceId, id), replayed: true as const };
  }

  /** Reference checks shared by create and update. Returns the field that doesn't belong. */
  async function checkReferences(
    tx: Tx,
    workspaceId: string,
    refs: { accountId: string; categoryId: string | null; payeeId: string | null },
  ): Promise<
    { ok: true; accountOnBudget: boolean; accountClosed: boolean } | { ok: false; field: Reference }
  > {
    const [account] = await tx
      .select({ onBudget: accounts.onBudget, closedAt: accounts.closedAt })
      .from(accounts)
      .where(and(eq(accounts.workspaceId, workspaceId), eq(accounts.id, refs.accountId)));
    if (!account) return { ok: false, field: "accountId" };
    if (refs.categoryId) {
      const [category] = await tx
        .select({ id: categories.id })
        .from(categories)
        .where(and(eq(categories.workspaceId, workspaceId), eq(categories.id, refs.categoryId)));
      if (!category) return { ok: false, field: "categoryId" };
    }
    if (refs.payeeId) {
      const [payee] = await tx
        .select({ id: payees.id })
        .from(payees)
        .where(and(eq(payees.workspaceId, workspaceId), eq(payees.id, refs.payeeId)));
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
    .use("*", requireAccess)
    .get("/:workspaceId/payees", requireWorkspaceRole("viewer"), async (c) => {
      const rows = await db
        .select({ id: payees.id, name: payees.name, lastCategoryId: payees.lastCategoryId })
        .from(payees)
        .where(eq(payees.workspaceId, c.get("workspace").id))
        .orderBy(asc(sql`lower(${payees.name})`));
      return c.json({ payees: rows });
    })
    .get("/:workspaceId/transactions/review-count", requireWorkspaceRole("viewer"), async (c) => {
      const query = z.object({ accountId: z.uuid().optional() }).safeParse(c.req.query());
      if (!query.success) return c.json({ error: "invalid_request" as const }, 400);
      const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(transactions)
        .innerJoin(accounts, eq(accounts.id, transactions.accountId))
        .leftJoin(counterpart, eq(counterpart.id, transactions.transferTransactionId))
        .leftJoin(counterpartAccount, eq(counterpartAccount.id, counterpart.accountId))
        .where(
          and(
            eq(accounts.workspaceId, c.get("workspace").id),
            query.data.accountId ? eq(transactions.accountId, query.data.accountId) : undefined,
            needsReview,
          ),
        );
      return c.json({ count: row?.count ?? 0 });
    })
    .get("/:workspaceId/transactions", requireWorkspaceRole("viewer"), async (c) => {
      const workspaceId = c.get("workspace").id;
      const query = listQuery.safeParse(c.req.query());
      if (!query.success) return c.json({ error: "invalid_request" as const }, 400);
      const { accountId, review, q, tags: tagIds, cursor, limit } = query.data;

      const conditions: (SQL | undefined)[] = [eq(accounts.workspaceId, workspaceId)];
      if (accountId) conditions.push(eq(accounts.id, accountId));
      if (review === "true") conditions.push(needsReview);
      if (q) {
        const pattern = `%${escapeLike(q)}%`;
        conditions.push(
          or(
            ilike(payees.name, pattern),
            ilike(transactions.memo, pattern),
            sql`exists (select 1 from ${transactionSplits} where ${transactionSplits.transactionId} = ${transactions.id} and ${transactionSplits.memo} ilike ${pattern})`,
            sql`exists (select 1 from ${transactionTags} inner join ${tags} on ${tags.id} = ${transactionTags.tagId} where ${transactionTags.transactionId} = ${transactions.id} and ${tags.name} ilike ${pattern})`,
          ),
        );
      }
      if (tagIds && tagIds.length > 0) {
        // OR between the tags; AND with everything else. Ids of other workspaces simply match nothing.
        conditions.push(
          sql`exists (select 1 from ${transactionTags} where ${transactionTags.transactionId} = ${transactions.id} and ${inArray(transactionTags.tagId, tagIds)})`,
        );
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
        .leftJoin(counterpart, eq(counterpart.id, transactions.transferTransactionId))
        .leftJoin(counterpartAccount, eq(counterpartAccount.id, counterpart.accountId))
        .where(and(...conditions))
        .orderBy(desc(transactions.date), desc(transactions.createdAt), desc(transactions.id))
        .limit(limit + 1);
      const page = rows.slice(0, limit);
      const last = rows.length > limit ? page.at(-1) : undefined;
      return c.json({
        transactions: await withSplits(
          db,
          page.map(({ createdAtKey: _key, ...row }) => row),
        ),
        nextCursor: last ? encodeCursor([last.date, last.createdAtKey, last.id]) : null,
      });
    })
    .post(
      "/:workspaceId/transactions",
      requireWorkspaceRole("editor"),
      jsonBody(createTransaction),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const input = c.req.valid("json");
        const create = () =>
          db.transaction(async (tx) => {
            // A repeated request with the same client id returns what the first one created.
            const known = input.id ? await replayOf(tx, workspaceId, input.id) : undefined;
            if (known) return known;
            const splitInput = input.splits ?? [];
            // Debt categories (ADR 0020): the debt category makes it a transfer to its account,
            // a transfer to a debt account takes the category.
            let transferAccountId = input.transferAccountId ?? null;
            let categoryId = input.categoryId ?? null;
            const own = await loadAccount(tx, workspaceId, input.accountId);
            if (own?.onBudget) {
              const links = await loadDebtLinks(tx, workspaceId);
              const resolved = resolveDebt(
                {
                  categoryId,
                  categoryChanged: categoryId !== null,
                  transferAccountId,
                  transferChanged: transferAccountId !== null,
                },
                links,
              );
              if (!resolved.ok) {
                return { failure: { error: resolved.error }, status: 400 as const };
              }
              ({ categoryId, transferAccountId } = resolved);
            }
            if (transferAccountId) {
              if (splitInput.length > 0) {
                return { failure: { error: "split_not_allowed" as const }, status: 400 as const };
              }
              const { id } = await createTransfer(tx, workspaceId, {
                ...(input.id && { id: input.id }),
                accountId: input.accountId,
                targetAccountId: transferAccountId,
                date: input.date,
                amount: input.amount,
                categoryId,
                memo: input.memo,
                cleared: input.cleared,
              });
              return { transaction: await mustGet(tx, workspaceId, id) };
            }
            const checked = await checkReferences(tx, workspaceId, {
              accountId: input.accountId,
              categoryId,
              payeeId: input.payeeId ?? null,
            });
            if (!checked.ok)
              return { failure: invalidReference(checked.field), status: 400 as const };
            if (checked.accountClosed) {
              return { failure: { error: "account_closed" as const }, status: 409 as const };
            }
            if (categoryId && !checked.accountOnBudget) {
              return { failure: { error: "category_not_allowed" as const }, status: 400 as const };
            }
            let lines: ResolvedSplitLine[] = [];
            if (splitInput.length > 0) {
              if (categoryId || !checked.accountOnBudget) {
                return { failure: { error: "split_not_allowed" as const }, status: 400 as const };
              }
              if (validateSplit(input.amount, splitInput) !== null) {
                return { failure: { error: "splits_mismatch" as const }, status: 400 as const };
              }
              const resolved = await resolveSplitLines(tx, workspaceId, splitInput);
              if (!resolved.ok) return { failure: resolved.failure, status: 400 as const };
              lines = resolved.lines;
            }
            const payeeId = input.payeeName
              ? ((await payeeByName(tx, workspaceId, input.payeeName)) ?? null)
              : (input.payeeId ?? null);
            const [created] = await tx
              .insert(transactions)
              .values({
                ...(input.id && { id: input.id }),
                accountId: input.accountId,
                date: input.date,
                amount: input.amount,
                payeeId,
                categoryId,
                memo: input.memo || null,
                cleared: input.cleared ? "cleared" : "uncleared",
              })
              .returning({ id: transactions.id });
            if (!created) throw new Error("transaction insert returned nothing");
            await replaceSplits(tx, created.id, lines);
            await rememberCategory(tx, payeeId, categoryId);
            return { transaction: await mustGet(tx, workspaceId, created.id) };
          });
        const result = await create()
          // Two requests with the same new id at once: the loser hits the primary key and
          // simply repeats, which now finds the winner's transaction.
          .catch((error) => {
            if (input.id && isUniqueViolation(error)) return create();
            throw error;
          })
          .catch(rejected);
        if ("failure" in result) return c.json(result.failure, result.status);
        return c.json(result.transaction, "replayed" in result ? 200 : 201);
      },
    )
    .patch(
      "/:workspaceId/transactions/:transactionId",
      requireWorkspaceRole("editor"),
      jsonBody(updateTransaction),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const input = c.req.valid("json");
        const result = await db
          .transaction(async (tx) => {
            const existing = await getTransaction(tx, workspaceId, c.req.param("transactionId"));
            if (!existing) return { failure: notFound, status: 404 as const };
            const accountId = input.accountId ?? existing.accountId;
            let target = input.transferAccountId;
            let categoryInput = input.categoryId;
            // Debt categories (ADR 0020): naming the debt category makes the transaction a
            // transfer to its account, a transfer to a debt account takes the category, and a
            // kept debt category goes when the transfer does. A payee sent along with a
            // transfer that only follows from the category is dropped, like linking does.
            let derivedTransfer = false;
            const own = await loadAccount(tx, workspaceId, accountId);
            if (own?.onBudget) {
              const links = await loadDebtLinks(tx, workspaceId);
              const stored = existing.transferAccountId ?? null;
              const wanted = target !== undefined ? target : stored;
              const resolved = resolveDebt(
                {
                  categoryId:
                    input.categoryId !== undefined ? input.categoryId : existing.categoryId,
                  categoryChanged:
                    input.categoryId !== undefined && input.categoryId !== existing.categoryId,
                  transferAccountId: wanted,
                  transferChanged: target !== undefined && target !== stored,
                },
                links,
              );
              if (!resolved.ok) {
                return { failure: { error: resolved.error }, status: 400 as const };
              }
              if (resolved.transferAccountId !== wanted) {
                target = resolved.transferAccountId;
                derivedTransfer = input.transferAccountId === undefined;
              }
              // What the category would be anyway; only a change by the debt rules counts as input.
              const baseline =
                input.categoryId !== undefined ? input.categoryId : existing.categoryId;
              if (resolved.categoryId !== baseline) categoryInput = resolved.categoryId;
            }
            // Reconciled transactions only change amount, date, account, transfer or cleared state
            // when the user unlocked them (docs/domain/data-model.md#transactions). Unchanged
            // values (the form sends everything) don't count, and neither does cleared: true.
            const [other] = existing.transferTransactionId
              ? await tx
                  .select({ cleared: transactions.cleared })
                  .from(transactions)
                  .where(eq(transactions.id, existing.transferTransactionId))
              : [];
            const changesMoney =
              (input.amount !== undefined && input.amount !== existing.amount) ||
              (input.date !== undefined && input.date !== existing.date);
            const changesLink = target !== undefined && target !== existing.transferAccountId;
            const newCleared =
              input.cleared === undefined
                ? undefined
                : input.cleared === true && existing.cleared === "reconciled"
                  ? undefined
                  : input.cleared === true || input.cleared === "cleared"
                    ? ("cleared" as const)
                    : ("uncleared" as const);
            const touchesReconciled =
              (existing.cleared === "reconciled" &&
                (changesMoney ||
                  changesLink ||
                  (input.accountId !== undefined && input.accountId !== existing.accountId) ||
                  newCleared !== undefined)) ||
              (other?.cleared === "reconciled" && (changesMoney || changesLink));
            if (touchesReconciled && !input.unlockReconciled) {
              return { failure: { error: "reconciled" as const }, status: 409 as const };
            }
            const wasTransfer = existing.transferTransactionId !== null;
            // Staying linked to the same other account, or becoming/unlinking/retargeting.
            const keepsLink =
              wasTransfer && (target === undefined || target === existing.transferAccountId);
            const isTransfer = target !== undefined ? target !== null : wasTransfer;
            if (isTransfer && (input.payeeId || input.payeeName) && !derivedTransfer) {
              return { failure: { error: "payee_not_allowed" as const }, status: 400 as const };
            }
            const payeeId = isTransfer
              ? null
              : input.payeeName
                ? ((await payeeByName(tx, workspaceId, input.payeeName)) ?? null)
                : input.payeeId !== undefined
                  ? input.payeeId
                  : existing.payeeId;
            let categoryId = categoryInput !== undefined ? categoryInput : existing.categoryId;
            // Split lines (ADR 0014): undefined keeps them, null or [] removes them.
            const wasSplit = (await loadSplits(tx, [existing.id])).has(existing.id);
            const newLines = input.splits === undefined ? undefined : (input.splits ?? []);
            const staysSplit = newLines === undefined ? wasSplit : newLines.length > 0;
            const amount = input.amount ?? existing.amount;
            let resolvedLines: ResolvedSplitLine[] | undefined;
            if (staysSplit) {
              if (isTransfer || categoryInput) {
                return { failure: { error: "split_not_allowed" as const }, status: 400 as const };
              }
              // New amount, old lines: the lines would no longer add up.
              if (newLines === undefined && amount !== existing.amount) {
                return { failure: { error: "splits_mismatch" as const }, status: 400 as const };
              }
              if (newLines !== undefined) {
                if (validateSplit(amount, newLines) !== null) {
                  return { failure: { error: "splits_mismatch" as const }, status: 400 as const };
                }
                const resolved = await resolveSplitLines(tx, workspaceId, newLines);
                if (!resolved.ok) return { failure: resolved.failure, status: 400 as const };
                resolvedLines = resolved.lines;
              }
              categoryId = null;
            }
            const checked = await checkReferences(tx, workspaceId, {
              accountId,
              categoryId,
              payeeId,
            });
            if (!checked.ok)
              return { failure: invalidReference(checked.field), status: 400 as const };
            if (
              input.accountId &&
              input.accountId !== existing.accountId &&
              checked.accountClosed
            ) {
              return { failure: { error: "account_closed" as const }, status: 409 as const };
            }

            // The other account decides whether this half may carry a category (ADR 0012).
            let otherOnBudget: boolean | undefined;
            if (isTransfer) {
              const otherId = keepsLink ? existing.transferAccountId : target;
              if (!otherId) throw new Error("transfer without other account");
              const other = keepsLink
                ? accountId === otherId
                  ? undefined
                  : await loadAccount(tx, workspaceId, otherId)
                : await transferTarget(tx, workspaceId, accountId, otherId);
              if (!other)
                return { failure: { error: "same_account" as const }, status: 400 as const };
              otherOnBudget = other.onBudget;
              if (!transferCategoryAllowed(checked.accountOnBudget, other.onBudget)) {
                if (categoryInput) {
                  return {
                    failure: { error: "category_not_allowed" as const },
                    status: 400 as const,
                  };
                }
                categoryId = null;
              }
            } else if (categoryId && !checked.accountOnBudget) {
              return { failure: { error: "category_not_allowed" as const }, status: 400 as const };
            }
            if (staysSplit && !checked.accountOnBudget) {
              return { failure: { error: "split_not_allowed" as const }, status: 400 as const };
            }

            if (wasTransfer && !keepsLink && existing.transferTransactionId) {
              await unlinkTransfer(tx, {
                id: existing.id,
                transferTransactionId: existing.transferTransactionId,
              });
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
                // "reconciled" is set by reconciliation; unlocked edits can take it back.
                ...(newCleared !== undefined && { cleared: newCleared }),
              })
              .where(eq(transactions.id, existing.id));
            if (resolvedLines) await replaceSplits(tx, existing.id, resolvedLines);
            else if (wasSplit && !staysSplit) await replaceSplits(tx, existing.id, []);
            if (keepsLink && existing.transferTransactionId) {
              // Both halves change together: date and (negated) amount; memo stays per side.
              await tx
                .update(transactions)
                .set({
                  updatedAt: new Date(),
                  ...(input.date !== undefined && { date: input.date }),
                  ...(input.amount !== undefined && { amount: -input.amount }),
                  ...(otherOnBudget !== undefined &&
                    !transferCategoryAllowed(otherOnBudget, checked.accountOnBudget) && {
                      categoryId: null,
                    }),
                })
                .where(eq(transactions.id, existing.transferTransactionId));
            } else if (isTransfer && target) {
              await linkTransfer(tx, workspaceId, existing.id, target);
            }
            if (!isTransfer && !staysSplit) await rememberCategory(tx, payeeId, categoryId);
            return { transaction: await mustGet(tx, workspaceId, existing.id) };
          })
          .catch(rejected);
        if ("failure" in result) return c.json(result.failure, result.status);
        return c.json(result.transaction);
      },
    )
    .post(
      "/:workspaceId/transactions/approve",
      requireWorkspaceRole("editor"),
      jsonBody(approveTransactions),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const ids = [...new Set(c.req.valid("json").ids)];
        const result = await db.transaction(async (tx) => {
          const owned = await tx
            .select({ id: transactions.id })
            .from(transactions)
            .innerJoin(accounts, eq(accounts.id, transactions.accountId))
            .where(and(eq(accounts.workspaceId, workspaceId), inArray(transactions.id, ids)));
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
    .delete(
      "/:workspaceId/transactions/:transactionId",
      requireWorkspaceRole("editor"),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const existing = await getTransaction(db, workspaceId, c.req.param("transactionId"));
        if (!existing) return c.json(notFound, 404);
        // Reconciled transactions (either half of a transfer) need the user's explicit unlock.
        const halves = [existing.id, existing.transferTransactionId].filter((x) => x !== null);
        const [reconciled] = await db
          .select({ id: transactions.id })
          .from(transactions)
          .where(and(inArray(transactions.id, halves), eq(transactions.cleared, "reconciled")));
        if (reconciled && c.req.query("unlockReconciled") !== "true") {
          return c.json({ error: "reconciled" as const }, 409);
        }
        // Both halves of a transfer go together.
        await db.transaction((tx) => deleteTransaction(tx, existing));
        return c.body(null, 204);
      },
    );
}

/**
 * "To review" (ADR 0011, 0012): on-budget, and not yet approved or without a category. A transfer
 * half needs no category unless the other account is a tracking account. Needs the
 * `counterpart` joins. A split (ADR 0014) has no category of its own: it needs review while a
 * line has none. Mirrors `needsReview` in packages/core.
 */
const needsReview = and(
  eq(accounts.onBudget, true),
  or(
    eq(transactions.approved, false),
    hasUncategorizedSplit,
    and(
      isNull(transactions.categoryId),
      sql`not ${hasSplits}`,
      or(isNull(transactions.transferTransactionId), eq(counterpartAccount.onBudget, false)),
    ),
  ),
);
