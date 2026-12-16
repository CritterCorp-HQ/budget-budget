/**
 * `/api/workspaces/:workspaceId/scheduled-transactions`: expected (recurring or future-dated)
 * transactions (docs/adr/0013-scheduled-transactions.md). Viewers read, editors write.
 *
 * Like the transaction routes, every id in a request is looked up within the budget: an id of
 * another budget is indistinguishable from one that does not exist.
 */
import { resolveDebt, transferCategoryAllowed } from "@budget-budget/core";
import { and, asc, eq, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { Hono } from "hono";
import { z } from "zod";
import type { authMiddleware, SessionEnv } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import { accounts, categories, payees, scheduledTransactions } from "../db/schema.ts";
import { localToday, type Today } from "../lib/clock.ts";
import { calendarDate, minorUnits } from "../lib/schemas.ts";
import { jsonBody, queryParams } from "../lib/validate.ts";
import { loadDebtLinks } from "../transactions/debt.ts";
import { payeeByName, type Tx } from "../transactions/payees.ts";
import { loadAccount, TransferRejection, transferTarget } from "../transactions/transfers.ts";
import {
  advance,
  enterOccurrence,
  lockSchedule,
  type MaterializeLogger,
  materializeDue,
} from "./materialize.ts";

const payeeName = z.string().trim().min(1).max(200);
const memo = z.string().trim().max(1000);

const frequency = z.object({
  unit: z.enum(["once", "day", "week", "month", "year"]),
  /** Every n units; ignored (1) for "once". */
  interval: z.number().int().min(1).max(1000).default(1),
});

const createSchedule = z
  .object({
    accountId: z.uuid(),
    /** Date of the first occurrence. */
    date: calendarDate,
    frequency,
    endDate: calendarDate.nullish(),
    amount: minorUnits,
    payeeId: z.uuid().nullish(),
    payeeName: payeeName.nullish(),
    transferAccountId: z.uuid().nullish(),
    categoryId: z.uuid().nullish(),
    memo: memo.nullish(),
  })
  .refine((t) => !(t.payeeId && t.payeeName), "payeeId and payeeName are mutually exclusive")
  .refine((t) => !(t.transferAccountId && (t.payeeId || t.payeeName)), "a transfer has no payee")
  .refine((t) => !t.endDate || t.endDate >= t.date, "endDate is before date");

const updateSchedule = z
  .object({
    accountId: z.uuid(),
    /** Date of the next occurrence; also restarts the monthly/yearly anchor day. */
    date: calendarDate,
    frequency,
    endDate: calendarDate.nullable(),
    amount: minorUnits,
    payeeId: z.uuid().nullable(),
    payeeName: payeeName.nullable(),
    transferAccountId: z.uuid().nullable(),
    categoryId: z.uuid().nullable(),
    memo: memo.nullable(),
  })
  .partial()
  .refine((t) => !(t.payeeId && t.payeeName), "payeeId and payeeName are mutually exclusive")
  .refine((t) => !(t.transferAccountId && (t.payeeId || t.payeeName)), "a transfer has no payee");

const listQuery = z.object({ accountId: z.uuid().optional() });

const targetAccount = alias(accounts, "target_account");

type Reference = "accountId" | "categoryId" | "payeeId";

export function scheduledTransactionRoutes({
  db,
  mw: { requireAccess, requireWorkspaceRole },
  today = localToday,
  log,
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
  today?: Today | undefined;
  log?: MaterializeLogger | undefined;
}) {
  const notFound = { error: "not_found" as const };
  const uuid = z.uuid();
  const invalidReference = (field: Reference) =>
    ({ error: "invalid_reference" as const, field }) as const;
  const rejected = (error: unknown) => {
    if (error instanceof TransferRejection) return { failure: error.failure, status: error.status };
    throw error;
  };

  const select = (client: Database | Tx = db) =>
    client
      .select({
        id: scheduledTransactions.id,
        accountId: scheduledTransactions.accountId,
        accountName: accounts.name,
        accountClosed: accounts.closedAt,
        transferAccountId: scheduledTransactions.transferAccountId,
        transferAccountName: targetAccount.name,
        nextDate: scheduledTransactions.nextDate,
        unit: scheduledTransactions.frequencyUnit,
        interval: scheduledTransactions.frequencyInterval,
        endDate: scheduledTransactions.endDate,
        amount: scheduledTransactions.amount,
        payeeId: scheduledTransactions.payeeId,
        payeeName: payees.name,
        categoryId: scheduledTransactions.categoryId,
        categoryName: categories.name,
        categoryIcon: categories.icon,
        memo: scheduledTransactions.memo,
      })
      .from(scheduledTransactions)
      .innerJoin(accounts, eq(accounts.id, scheduledTransactions.accountId))
      .leftJoin(targetAccount, eq(targetAccount.id, scheduledTransactions.transferAccountId))
      .leftJoin(payees, eq(payees.id, scheduledTransactions.payeeId))
      .leftJoin(categories, eq(categories.id, scheduledTransactions.categoryId));

  type Selected = Awaited<ReturnType<ReturnType<typeof select>["limit"]>>[number];
  const present = ({ unit, interval, accountClosed, memo, ...row }: Selected) => ({
    ...row,
    accountClosed: accountClosed !== null,
    frequency: { unit, interval },
    memo: memo ?? "",
  });

  /** The schedule as the API shows it, or null once it is finished (deleted). */
  async function findPresented(client: Database | Tx, workspaceId: string, id: string) {
    if (!uuid.safeParse(id).success) return null;
    const [row] = await select(client).where(
      and(eq(scheduledTransactions.workspaceId, workspaceId), eq(scheduledTransactions.id, id)),
    );
    return row ? present(row) : null;
  }

  interface Fields {
    accountId: string;
    transferAccountId: string | null;
    categoryId: string | null;
    payeeId: string | null;
  }

  /**
   * The rules of transactions (ADR 0011, 0012) for a schedule: references live in the budget, no
   * category in a tracking account, transfers have no payee and categories only where the
   * accounts allow one. `dropCategory` clears a category the rules no longer allow instead of
   * rejecting it (when the user did not just ask for it). Debt categories (ADR 0020) follow the
   * rules of transactions: naming the category makes the schedule a transfer to its account, a
   * transfer to a debt account takes the category (`transferChanged`: the user just named it).
   */
  async function validate(
    tx: Tx,
    workspaceId: string,
    f: Fields,
    {
      checkClosedAccount,
      dropCategory,
      transferChanged,
    }: { checkClosedAccount: boolean; dropCategory: boolean; transferChanged: boolean },
  ): Promise<
    | { failure: object; status: 400 | 409 }
    | { categoryId: string | null; payeeId: string | null; transferAccountId: string | null }
  > {
    const account = await loadAccount(tx, workspaceId, f.accountId);
    if (!account) return { failure: invalidReference("accountId"), status: 400 };
    if (checkClosedAccount && account.closed) {
      return { failure: { error: "account_closed" as const }, status: 409 };
    }
    if (f.categoryId) {
      const [category] = await tx
        .select({ id: categories.id })
        .from(categories)
        .where(and(eq(categories.workspaceId, workspaceId), eq(categories.id, f.categoryId)));
      if (!category) return { failure: invalidReference("categoryId"), status: 400 };
    }
    if (f.payeeId) {
      const [payee] = await tx
        .select({ id: payees.id })
        .from(payees)
        .where(and(eq(payees.workspaceId, workspaceId), eq(payees.id, f.payeeId)));
      if (!payee) return { failure: invalidReference("payeeId"), status: 400 };
    }
    let categoryId = f.categoryId;
    let transferAccountId = f.transferAccountId;
    if (account.onBudget) {
      const resolved = resolveDebt(
        {
          categoryId,
          categoryChanged: !dropCategory && categoryId !== null,
          transferAccountId,
          transferChanged,
        },
        await loadDebtLinks(tx, workspaceId),
      );
      if (!resolved.ok) return { failure: { error: resolved.error }, status: 400 };
      ({ categoryId, transferAccountId } = resolved);
    }
    let allowed = account.onBudget;
    if (transferAccountId) {
      const target = await transferTarget(tx, workspaceId, f.accountId, transferAccountId);
      allowed = transferCategoryAllowed(account.onBudget, target.onBudget);
    }
    if (categoryId && !allowed) {
      if (!dropCategory) {
        return { failure: { error: "category_not_allowed" as const }, status: 400 };
      }
      categoryId = null;
    }
    return { categoryId, payeeId: transferAccountId ? null : f.payeeId, transferAccountId };
  }

  return new Hono<SessionEnv>()
    .use("*", requireAccess)
    .get(
      "/:workspaceId/scheduled-transactions",
      requireWorkspaceRole("viewer"),
      queryParams(listQuery),
      async (c) => {
        const { accountId } = c.req.valid("query");
        const rows = await select()
          .where(
            and(
              eq(scheduledTransactions.workspaceId, c.get("workspace").id),
              // The target account of a transfer sees the schedule too.
              accountId
                ? or(
                    eq(scheduledTransactions.accountId, accountId),
                    eq(scheduledTransactions.transferAccountId, accountId),
                  )
                : undefined,
            ),
          )
          .orderBy(asc(scheduledTransactions.nextDate), asc(scheduledTransactions.createdAt));
        return c.json({ scheduledTransactions: rows.map(present) });
      },
    )
    .post(
      "/:workspaceId/scheduled-transactions",
      requireWorkspaceRole("editor"),
      jsonBody(createSchedule),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const input = c.req.valid("json");
        const once = input.frequency.unit === "once";
        const result = await db
          .transaction(async (tx) => {
            const checked = await validate(
              tx,
              workspaceId,
              {
                accountId: input.accountId,
                transferAccountId: input.transferAccountId ?? null,
                categoryId: input.categoryId ?? null,
                payeeId: input.payeeId ?? null,
              },
              {
                checkClosedAccount: true,
                dropCategory: false,
                transferChanged: input.transferAccountId != null,
              },
            );
            if ("failure" in checked) return checked;
            const payeeId = checked.transferAccountId
              ? null
              : input.payeeName
                ? ((await payeeByName(tx, workspaceId, input.payeeName)) ?? null)
                : checked.payeeId;
            const [created] = await tx
              .insert(scheduledTransactions)
              .values({
                workspaceId,
                accountId: input.accountId,
                transferAccountId: checked.transferAccountId,
                nextDate: input.date,
                anchorDate: input.date,
                frequencyUnit: input.frequency.unit,
                frequencyInterval: once ? 1 : input.frequency.interval,
                endDate: once ? null : (input.endDate ?? null),
                amount: input.amount,
                payeeId,
                categoryId: checked.categoryId,
                memo: input.memo || null,
              })
              .returning({ id: scheduledTransactions.id });
            if (!created) throw new Error("schedule insert returned nothing");
            return { id: created.id };
          })
          .catch(rejected);
        if ("failure" in result) return c.json(result.failure, result.status);
        // An occurrence that is already due is entered right away.
        const entered = await materializeDue(db, {
          today: today(),
          scheduleId: result.id,
          log,
        });
        return c.json({ schedule: await findPresented(db, workspaceId, result.id), entered }, 201);
      },
    )
    .patch(
      "/:workspaceId/scheduled-transactions/:scheduleId",
      requireWorkspaceRole("editor"),
      jsonBody(updateSchedule),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const input = c.req.valid("json");
        const result = await db
          .transaction(async (tx) => {
            const existing = await lockSchedule(tx, workspaceId, c.req.param("scheduleId"));
            if (!existing) return { failure: notFound, status: 404 as const };
            const accountId = input.accountId ?? existing.accountId;
            const transferAccountId =
              input.transferAccountId !== undefined
                ? input.transferAccountId
                : existing.transferAccountId;
            if (transferAccountId && (input.payeeId || input.payeeName)) {
              return { failure: { error: "payee_not_allowed" as const }, status: 400 as const };
            }
            const checked = await validate(
              tx,
              workspaceId,
              {
                accountId,
                transferAccountId,
                categoryId: input.categoryId !== undefined ? input.categoryId : existing.categoryId,
                payeeId: input.payeeId !== undefined ? input.payeeId : existing.payeeId,
              },
              {
                checkClosedAccount:
                  input.accountId !== undefined && input.accountId !== existing.accountId,
                dropCategory: input.categoryId === undefined,
                transferChanged:
                  input.transferAccountId !== undefined &&
                  input.transferAccountId !== existing.transferAccountId,
              },
            );
            if ("failure" in checked) return checked;
            const payeeId = checked.transferAccountId
              ? null
              : input.payeeName
                ? ((await payeeByName(tx, workspaceId, input.payeeName)) ?? null)
                : checked.payeeId;
            const unit = input.frequency?.unit ?? existing.frequencyUnit;
            const once = unit === "once";
            const restarts = input.date !== undefined || input.frequency !== undefined;
            const nextDate = input.date ?? existing.nextDate;
            const endDate = once
              ? null
              : input.endDate !== undefined
                ? input.endDate
                : existing.endDate;
            if (endDate && endDate < nextDate) {
              return { failure: { error: "invalid_request" as const }, status: 400 as const };
            }
            await tx
              .update(scheduledTransactions)
              .set({
                accountId,
                transferAccountId: checked.transferAccountId,
                payeeId,
                categoryId: checked.categoryId,
                nextDate,
                // A re-dated or re-timed series starts over from its next date.
                ...(restarts && { anchorDate: nextDate }),
                frequencyUnit: unit,
                frequencyInterval: once
                  ? 1
                  : (input.frequency?.interval ?? existing.frequencyInterval),
                endDate,
                ...(input.amount !== undefined && { amount: input.amount }),
                ...(input.memo !== undefined && { memo: input.memo || null }),
              })
              .where(eq(scheduledTransactions.id, existing.id));
            return { id: existing.id };
          })
          .catch(rejected);
        if ("failure" in result) return c.json(result.failure, result.status);
        const entered = await materializeDue(db, { today: today(), scheduleId: result.id, log });
        return c.json({ schedule: await findPresented(db, workspaceId, result.id), entered });
      },
    )
    .delete(
      "/:workspaceId/scheduled-transactions/:scheduleId",
      requireWorkspaceRole("editor"),
      async (c) => {
        const id = c.req.param("scheduleId");
        if (!uuid.safeParse(id).success) return c.json(notFound, 404);
        const deleted = await db
          .delete(scheduledTransactions)
          .where(
            and(
              eq(scheduledTransactions.workspaceId, c.get("workspace").id),
              eq(scheduledTransactions.id, id),
            ),
          )
          .returning({ id: scheduledTransactions.id });
        return deleted.length > 0 ? c.body(null, 204) : c.json(notFound, 404);
      },
    )
    .post(
      "/:workspaceId/scheduled-transactions/:scheduleId/skip",
      requireWorkspaceRole("editor"),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const outcome = await db.transaction(async (tx) => {
          const existing = await lockSchedule(tx, workspaceId, c.req.param("scheduleId"));
          if (!existing) return undefined;
          await advance(tx, existing);
          return existing.id;
        });
        if (!outcome) return c.json(notFound, 404);
        return c.json({ schedule: await findPresented(db, workspaceId, outcome) });
      },
    )
    .post(
      "/:workspaceId/scheduled-transactions/:scheduleId/enter-now",
      requireWorkspaceRole("editor"),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const result = await db
          .transaction(async (tx) => {
            const existing = await lockSchedule(tx, workspaceId, c.req.param("scheduleId"));
            if (!existing) return { failure: notFound, status: 404 as const };
            // Entered with its scheduled date, like YNAB; a future date makes a future transaction.
            const entered = await enterOccurrence(tx, existing, existing.nextDate);
            await advance(tx, existing);
            return { id: existing.id, transactionId: entered.id };
          })
          .catch(rejected);
        if ("failure" in result) return c.json(result.failure, result.status);
        return c.json({
          schedule: await findPresented(db, workspaceId, result.id),
          transactionId: result.transactionId,
        });
      },
    );
}
