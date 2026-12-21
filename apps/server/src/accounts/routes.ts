/**
 * `/api/workspaces/:workspaceId/accounts`: manual (and later synced) accounts with their balances
 * (docs/domain/data-model.md#accounts). Viewers read, editors write.
 */
import { INVESTMENT_ACCOUNT_TYPES } from "@budget-budget/core";
import { and, asc, eq, inArray, notExists, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { authMiddleware, SessionEnv } from "../auth/middleware.ts";
import { loadBudgetSettings } from "../budget-settings/routes.ts";
import type { Database } from "../db/client.ts";
import {
  accounts,
  accountType,
  bankAccounts,
  categories,
  reconciliations,
  transactions,
} from "../db/schema.ts";
import { restartReturnAccrual } from "../investments/booking.ts";
import { localToday, type Today } from "../lib/clock.ts";
import { calendarDate, minorUnits } from "../lib/schemas.ts";
import { jsonBody } from "../lib/validate.ts";
import { restartAccrual } from "../loans/booking.ts";
import { disablePaymentCategory, enablePaymentCategory } from "./payment-category.ts";
import { bookAdjustment, reconcileAccount } from "./reconcile.ts";

const name = z.string().trim().min(1).max(100);
const type = z.enum(accountType.enumValues);

/** Loans and investments are tracking accounts by default, everything else is on budget. */
export const defaultOnBudget = (t: (typeof accountType.enumValues)[number]) =>
  t !== "loan" && t !== "investment";

const createAccount = z.object({
  name,
  type,
  onBudget: z.boolean().optional(),
  startingBalance: z.object({ amount: minorUnits, date: calendarDate }).optional(),
});
const updateAccount = z.object({
  name: name.optional(),
  type: type.optional(),
  onBudget: z.boolean().optional(),
  /** Credit cards only: use a payment category (ADR 0016). */
  paymentCategory: z.boolean().optional(),
});
const balanceAdjustment = z.object({ memo: z.string().trim().min(1).max(200).optional() });
const reconcile = z.object({
  /** The balance the user confirms, in minor units. */
  balance: minorUnits,
  adjust: z.boolean().optional(),
  memo: z.string().trim().min(1).max(200).optional(),
});
const reorderAccounts = z.object({ ids: z.array(z.uuid()).min(1).max(500) });

const isInvestmentType = (type: string | undefined) =>
  INVESTMENT_ACCOUNT_TYPES.some((t) => t === type);

export function accountRoutes({
  db,
  mw: { requireAccess, requireWorkspaceRole },
  today = localToday,
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
  today?: Today | undefined;
}) {
  /** Accounts of the budget with total and cleared balance (cleared includes reconciled). */
  async function listAccounts(workspaceId: string, accountId?: string) {
    const rows = await db
      .select({
        id: accounts.id,
        name: accounts.name,
        type: accounts.type,
        onBudget: accounts.onBudget,
        currency: accounts.currency,
        sortOrder: accounts.sortOrder,
        closedAt: accounts.closedAt,
        balance: sql<number>`coalesce(sum(${transactions.amount}), 0)::float8`,
        clearedBalance: sql<number>`coalesce(sum(${transactions.amount}) filter (where ${transactions.cleared} <> 'uncleared'), 0)::float8`,
        pendingBalance: sql<number>`coalesce(sum(${transactions.amount}) filter (where ${transactions.pending} and ${transactions.cleared} = 'uncleared'), 0)::float8`,
        bankBalance: bankAccounts.bankBalance,
        bankBalanceAt: bankAccounts.bankBalanceAt,
        paymentCategoryId: sql<
          string | null
        >`(select ${categories.id} from ${categories} where ${categories.paymentAccountId} = ${accounts.id})`,
        debtCategoryId: sql<
          string | null
        >`(select ${categories.id} from ${categories} where ${categories.debtAccountId} = ${accounts.id})`,
        lastReconciledAt: sql<
          string | null
        >`(select max(${reconciliations.reconciledAt}) from ${reconciliations} where ${reconciliations.accountId} = ${accounts.id})`,
        lastReconciledBalance: sql<
          number | null
        >`(select ${reconciliations.balance}::float8 from ${reconciliations} where ${reconciliations.accountId} = ${accounts.id} order by ${reconciliations.reconciledAt} desc limit 1)`,
      })
      .from(accounts)
      .leftJoin(transactions, eq(transactions.accountId, accounts.id))
      .leftJoin(bankAccounts, eq(bankAccounts.accountId, accounts.id))
      .where(
        and(
          eq(accounts.workspaceId, workspaceId),
          accountId ? eq(accounts.id, accountId) : undefined,
        ),
      )
      .groupBy(accounts.id, bankAccounts.id)
      .orderBy(asc(accounts.sortOrder), asc(accounts.name), asc(accounts.createdAt));
    return rows.map(({ closedAt, bankBalance, bankBalanceAt, lastReconciledAt, ...row }) => ({
      ...row,
      closedAt: closedAt?.toISOString() ?? null,
      lastReconciledAt: lastReconciledAt ? new Date(lastReconciledAt).toISOString() : null,
      // What the bank reported at the last sync and how far we are from it. Imported transactions
      // are booked = cleared, and transactions entered by hand but not yet at the bank stay
      // uncleared, so the comparison is against the *cleared* balance.
      bank:
        bankBalance === null
          ? null
          : {
              balance: bankBalance,
              balanceAt: bankBalanceAt?.toISOString() ?? null,
              difference: bankBalance - row.clearedBalance,
            },
    }));
  }

  /** Whether the account belongs to the budget. */
  async function ownAccount(workspaceId: string, id: string) {
    const [row] = await db
      .select({
        id: accounts.id,
        name: accounts.name,
        type: accounts.type,
        onBudget: accounts.onBudget,
        closedAt: accounts.closedAt,
      })
      .from(accounts)
      .where(and(eq(accounts.workspaceId, workspaceId), eq(accounts.id, id)));
    return row;
  }

  const notFound = { error: "not_found" as const };
  const uuid = z.uuid();

  return (
    new Hono<SessionEnv>()
      .use("*", requireAccess)
      .get("/:workspaceId/accounts", requireWorkspaceRole("viewer"), async (c) => {
        const all = await listAccounts(c.get("workspace").id);
        const sum = (onBudget: boolean) =>
          all.filter((a) => a.onBudget === onBudget).reduce((total, a) => total + a.balance, 0);
        // Closed accounts are hidden unless asked for, but their balances still count.
        const includeClosed = c.req.query("includeClosed") === "true";
        return c.json({
          accounts: includeClosed ? all : all.filter((a) => a.closedAt === null),
          totals: { onBudget: sum(true), tracking: sum(false) },
        });
      })
      .post(
        "/:workspaceId/accounts",
        requireWorkspaceRole("editor"),
        jsonBody(createAccount),
        async (c) => {
          const budget = c.get("workspace");
          const input = c.req.valid("json");
          const onBudget = input.onBudget ?? defaultOnBudget(input.type);
          const id = await db.transaction(async (tx) => {
            const [last] = await tx
              .select({ max: sql<number>`coalesce(max(${accounts.sortOrder}), -1)::int` })
              .from(accounts)
              .where(eq(accounts.workspaceId, budget.id));
            const [created] = await tx
              .insert(accounts)
              .values({
                workspaceId: budget.id,
                name: input.name,
                type: input.type,
                onBudget,
                currency: (await loadBudgetSettings(tx, budget.id)).currency,
                sortOrder: (last?.max ?? -1) + 1,
              })
              .returning({ id: accounts.id });
            if (!created) throw new Error("account insert returned nothing");
            const start = input.startingBalance;
            if (start && start.amount !== 0) {
              // On budget, the opening balance is money to assign (YNAB does the same).
              const [income] = onBudget
                ? await tx
                    .select({ id: categories.id })
                    .from(categories)
                    .where(
                      and(eq(categories.workspaceId, budget.id), eq(categories.kind, "income")),
                    )
                : [];
              await tx.insert(transactions).values({
                accountId: created.id,
                date: start.date,
                amount: start.amount,
                categoryId: income?.id ?? null,
                cleared: "cleared",
                startingBalance: true,
              });
            }
            return created.id;
          });
          const [account] = await listAccounts(budget.id, id);
          return c.json(account, 201);
        },
      )
      // Before "/:accountId" so "reorder" isn't read as an id.
      .post(
        "/:workspaceId/accounts/reorder",
        requireWorkspaceRole("editor"),
        jsonBody(reorderAccounts),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const { ids } = c.req.valid("json");
          if (new Set(ids).size !== ids.length)
            return c.json({ error: "invalid_request" as const }, 400);
          const owned = await db
            .select({ id: accounts.id })
            .from(accounts)
            .where(and(eq(accounts.workspaceId, workspaceId), inArray(accounts.id, ids)));
          if (owned.length !== ids.length)
            return c.json({ error: "invalid_reference" as const }, 400);
          // `ids` may be a subset (one section of the navigation, no closed accounts): the listed
          // accounts take over each other's places in the budget-wide order, the others keep theirs.
          await db.transaction(async (tx) => {
            const current = await tx
              .select({ id: accounts.id })
              .from(accounts)
              .where(eq(accounts.workspaceId, workspaceId))
              .orderBy(asc(accounts.sortOrder), asc(accounts.name), asc(accounts.createdAt));
            const listed = new Set(ids);
            const queue = [...ids];
            const merged = current.map((row) =>
              listed.has(row.id) ? (queue.shift() ?? row.id) : row.id,
            );
            for (const [index, id] of merged.entries()) {
              await tx
                .update(accounts)
                .set({ sortOrder: index })
                .where(and(eq(accounts.workspaceId, workspaceId), eq(accounts.id, id)));
            }
          });
          return c.json({ accounts: (await listAccounts(workspaceId)).map((a) => a.id) });
        },
      )
      .patch(
        "/:workspaceId/accounts/:accountId",
        requireWorkspaceRole("editor"),
        jsonBody(updateAccount),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const id = c.req.param("accountId");
          const input = c.req.valid("json");
          const existing = uuid.safeParse(id).success
            ? await ownAccount(workspaceId, id)
            : undefined;
          if (!existing) return c.json(notFound, 404);
          if (input.onBudget !== undefined && input.onBudget !== existing.onBudget) {
            // Categorized transactions would suddenly count as tracking (or vice versa).
            const [used] = await db
              .select({ id: transactions.id })
              .from(transactions)
              .where(eq(transactions.accountId, id))
              .limit(1);
            if (used) return c.json({ error: "has_transactions" as const }, 409);
          }
          const type = input.type ?? existing.type;
          const onBudget = input.onBudget ?? existing.onBudget;
          // A debt category (ADR 0020) needs its account to stay a tracking account.
          if (onBudget && !existing.onBudget) {
            const [debt] = await db
              .select({ id: categories.id })
              .from(categories)
              .where(eq(categories.debtAccountId, id));
            if (debt) return c.json({ error: "has_debt_category" as const }, 409);
          }
          if (input.paymentCategory === true && (type !== "credit_card" || !onBudget)) {
            return c.json({ error: "not_a_credit_card" as const }, 400);
          }
          const [linked] = await db
            .select({ id: categories.id })
            .from(categories)
            .where(eq(categories.paymentAccountId, id));
          // Type and budget membership can't change while the card has a payment category.
          if (linked && input.paymentCategory !== false && (type !== "credit_card" || !onBudget)) {
            return c.json({ error: "has_payment_category" as const }, 409);
          }
          const changes = {
            ...(input.name !== undefined && { name: input.name }),
            ...(input.type !== undefined && { type: input.type }),
            ...(input.onBudget !== undefined && { onBudget: input.onBudget }),
          };
          await db.transaction(async (tx) => {
            if (Object.keys(changes).length > 0) {
              await tx
                .update(accounts)
                .set(changes)
                .where(and(eq(accounts.workspaceId, workspaceId), eq(accounts.id, id)));
            }
            // An account that becomes a loan again doesn't owe interest for the time in between.
            if (input.type === "loan" && existing.type !== "loan") {
              await restartAccrual(tx, id, today());
            }
            // Likewise for an account that becomes an investment or savings account again.
            if (isInvestmentType(input.type) && !isInvestmentType(existing.type)) {
              await restartReturnAccrual(tx, id, today());
            }
            if (input.paymentCategory === true) {
              await enablePaymentCategory(tx, workspaceId, {
                id,
                name: input.name ?? existing.name,
              });
            } else if (input.paymentCategory === false) {
              await disablePaymentCategory(tx, id);
            } else if (linked && input.name !== undefined) {
              // The category is named after the account until the user renames it.
              await tx
                .update(categories)
                .set({ name: input.name })
                .where(and(eq(categories.id, linked.id), eq(categories.name, existing.name)));
            }
          });
          const [account] = await listAccounts(workspaceId, id);
          return c.json(account);
        },
      )
      // Books the difference to the bank's balance as a cleared, approved transaction (ADR 0011).
      .post(
        "/:workspaceId/accounts/:accountId/balance-adjustment",
        requireWorkspaceRole("editor"),
        jsonBody(balanceAdjustment),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const id = c.req.param("accountId");
          const existing = uuid.safeParse(id).success
            ? await ownAccount(workspaceId, id)
            : undefined;
          if (!existing) return c.json(notFound, 404);
          if (existing.closedAt) return c.json({ error: "account_closed" as const }, 409);
          const memo = c.req.valid("json").memo ?? "Balance adjustment";
          const booked = await db.transaction(async (tx) => {
            // Lock the account row so two clicks can't both book the same difference.
            await tx.execute(
              sql`select 1 from ${accounts} where ${accounts.id} = ${id} for update`,
            );
            const [row] = await tx
              .select({
                bankBalance: bankAccounts.bankBalance,
                cleared: sql<number>`coalesce((select sum(${transactions.amount}) from ${transactions} where ${transactions.accountId} = ${accounts.id} and ${transactions.cleared} <> 'uncleared'), 0)::float8`,
              })
              .from(accounts)
              .leftJoin(bankAccounts, eq(bankAccounts.accountId, accounts.id))
              .where(eq(accounts.id, id));
            if (!row || row.bankBalance === null) return false;
            const difference = row.bankBalance - row.cleared;
            if (difference === 0) return false;
            await bookAdjustment(tx, {
              workspaceId,
              accountId: id,
              onBudget: existing.onBudget,
              amount: difference,
              memo,
            });
            return true;
          });
          if (!booked) return c.json({ error: "no_difference" as const }, 409);
          const [account] = await listAccounts(workspaceId, id);
          return c.json(account, 201);
        },
      )
      // Confirms the cleared balance against the bank: cleared transactions become reconciled.
      .post(
        "/:workspaceId/accounts/:accountId/reconcile",
        requireWorkspaceRole("editor"),
        jsonBody(reconcile),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const id = c.req.param("accountId");
          const input = c.req.valid("json");
          const existing = uuid.safeParse(id).success
            ? await ownAccount(workspaceId, id)
            : undefined;
          if (!existing) return c.json(notFound, 404);
          if (existing.closedAt) return c.json({ error: "account_closed" as const }, 409);
          const result = await db.transaction(async (tx) => {
            const outcome = await reconcileAccount(tx, {
              workspaceId,
              accountId: id,
              onBudget: existing.onBudget,
              balance: input.balance,
              adjust: input.adjust ?? false,
              memo: input.memo ?? "Reconciliation adjustment",
            });
            if (!outcome.ok) return outcome;
            const [adjustment] = outcome.adjustmentId
              ? await tx
                  .select({
                    id: transactions.id,
                    accountId: transactions.accountId,
                    date: transactions.date,
                    amount: transactions.amount,
                    categoryId: transactions.categoryId,
                    memo: transactions.memo,
                    cleared: transactions.cleared,
                  })
                  .from(transactions)
                  .where(eq(transactions.id, outcome.adjustmentId))
              : [];
            return { ...outcome, adjustment: adjustment ?? null };
          });
          if (!result.ok) {
            return c.json(
              {
                error: "balance_mismatch" as const,
                clearedBalance: result.clearedBalance,
                difference: result.difference,
              },
              409,
            );
          }
          return c.json({
            reconciled: result.reconciled,
            adjustment: result.adjustment,
            reconciledAt: result.reconciledAt,
            balance: result.balance,
          });
        },
      )
      .post("/:workspaceId/accounts/:accountId/close", requireWorkspaceRole("editor"), (c) =>
        setClosed(c.get("workspace").id, c.req.param("accountId"), true).then((account) =>
          account ? c.json(account) : c.json(notFound, 404),
        ),
      )
      .post("/:workspaceId/accounts/:accountId/reopen", requireWorkspaceRole("editor"), (c) =>
        setClosed(c.get("workspace").id, c.req.param("accountId"), false).then((account) =>
          account ? c.json(account) : c.json(notFound, 404),
        ),
      )
      .delete("/:workspaceId/accounts/:accountId", requireWorkspaceRole("editor"), async (c) => {
        const workspaceId = c.get("workspace").id;
        const id = c.req.param("accountId");
        if (!uuid.safeParse(id).success || !(await ownAccount(workspaceId, id))) {
          return c.json(notFound, 404);
        }
        // Accounts with history are closed, not deleted: the history stays (and keeps counting).
        // Only the opening balance doesn't count as history; it goes with the account (cascade).
        // One statement, so a transaction entered meanwhile can't be deleted along with it.
        const deleted = await db
          .delete(accounts)
          .where(
            and(
              eq(accounts.workspaceId, workspaceId),
              eq(accounts.id, id),
              notExists(
                db
                  .select({ id: transactions.id })
                  .from(transactions)
                  .where(
                    and(eq(transactions.accountId, id), eq(transactions.startingBalance, false)),
                  ),
              ),
            ),
          )
          .returning({ id: accounts.id });
        if (deleted.length === 0) return c.json({ error: "has_transactions" as const }, 409);
        return c.body(null, 204);
      })
  );

  async function setClosed(workspaceId: string, id: string, closed: boolean) {
    if (!uuid.safeParse(id).success || !(await ownAccount(workspaceId, id))) return undefined;
    await db.transaction(async (tx) => {
      await tx
        .update(accounts)
        .set({ closedAt: closed ? new Date() : null })
        .where(and(eq(accounts.workspaceId, workspaceId), eq(accounts.id, id)));
      // No interest is booked for the time an account was closed.
      if (!closed) {
        await restartAccrual(tx, id, today());
        await restartReturnAccrual(tx, id, today());
      }
    });
    return (await listAccounts(workspaceId, id))[0];
  }
}
