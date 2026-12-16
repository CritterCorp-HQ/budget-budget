/**
 * Applying rules to transactions that were imported already (docs/domain/data-model.md#rules):
 * `POST /api/workspaces/:workspaceId/rules/apply` (all rules) and `…/rules/:ruleId/apply` (one rule).
 * Viewers may only dry-run, editors apply.
 */
import { applyRules, outcomeOfRule, type Rule } from "@budget-budget/core";
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { type authMiddleware, hasRole, type SessionEnv } from "../auth/middleware.ts";
import { ruleSubject } from "../bank/mapping.ts";
import type { Database } from "../db/client.ts";
import { accounts, categories, payeeRules, payees, transactions } from "../db/schema.ts";
import type { Transaction } from "../integrations/enable-banking/types.ts";
import { jsonBody } from "../lib/validate.ts";
import { loadDebtLinks } from "../transactions/debt.ts";
import { hasSplits } from "../transactions/splits.ts";
import { linkTransfer, ruleTransferTarget } from "../transactions/transfers.ts";

const body = z.object({
  scope: z.enum(["unreviewed", "all"]).default("unreviewed"),
  dryRun: z.boolean().default(false),
});

const PREVIEW_LIMIT = 50;

interface Side {
  payeeName: string | null;
  /** Set instead of `payeeName` for a transfer. */
  transferAccountName: string | null;
  categoryName: string | null;
  categoryIcon: string | null;
}

export function ruleApplyRoutes({
  db,
  mw: { requireAccess, requireWorkspaceRole },
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
}) {
  /**
   * The same outcome an import would produce today, restricted to `ruleId` when given. Approval
   * and the payee's remembered category are left alone; transfers, splits, starting balances and
   * hand-entered transactions are not candidates; tracking accounts get no category. A rule
   * that sets a debt category (ADR 0020) turns the transaction into a transfer to its account.
   */
  async function apply(
    workspaceId: string,
    ruleId: string | null,
    scope: "unreviewed" | "all",
    dryRun: boolean,
  ) {
    return db.transaction(async (tx) => {
      const rules: Rule[] = await tx
        .select({
          id: payeeRules.id,
          field: payeeRules.field,
          operator: payeeRules.operator,
          value: payeeRules.value,
          amount: payeeRules.amount,
          setPayeeId: payeeRules.setPayeeId,
          setTransferAccountId: payeeRules.setTransferAccountId,
          setCategoryId: payeeRules.setCategoryId,
        })
        .from(payeeRules)
        .where(eq(payeeRules.workspaceId, workspaceId))
        .orderBy(asc(payeeRules.sortOrder), asc(payeeRules.createdAt), asc(payeeRules.id));
      if (ruleId !== null && !rules.some((r) => r.id === ruleId)) return null;

      const rows = await tx
        .select({
          id: transactions.id,
          accountId: transactions.accountId,
          date: transactions.date,
          amount: transactions.amount,
          payeeId: transactions.payeeId,
          categoryId: transactions.categoryId,
          importData: transactions.importData,
          accountName: accounts.name,
          onBudget: accounts.onBudget,
        })
        .from(transactions)
        .innerJoin(accounts, eq(accounts.id, transactions.accountId))
        .where(
          and(
            eq(accounts.workspaceId, workspaceId),
            isNotNull(transactions.importData),
            isNull(transactions.transferTransactionId),
            eq(transactions.startingBalance, false),
            // Rules never split or recategorize a split (ADR 0014).
            sql`not ${hasSplits}`,
            scope === "unreviewed"
              ? or(
                  eq(transactions.approved, false),
                  and(eq(accounts.onBudget, true), isNull(transactions.categoryId)),
                )
              : undefined,
          ),
        )
        .orderBy(asc(transactions.date), asc(transactions.id));

      const debtLinks = await loadDebtLinks(tx, workspaceId);
      const changes: {
        id: string;
        payeeId: string | null;
        categoryId: string | null;
        /** The account the transaction becomes a transfer to (a rule's, else the debt account). */
        transferTo: string | null;
        /** Only the transfer a rule asked for, for the preview. */
        ruleTransfer: string | null;
        row: (typeof rows)[number];
      }[] = [];
      let matched = 0;
      for (const row of rows) {
        const subject = ruleSubject(row.importData as Transaction, row.amount);
        const outcome =
          ruleId === null ? applyRules(rules, subject) : outcomeOfRule(rules, subject, ruleId);
        if (
          outcome.payeeId === null &&
          outcome.transferAccountId === null &&
          outcome.categoryId === null
        )
          continue;
        matched++;
        // An unusable transfer target (closed, the account itself) counts as no action.
        const ruleTransfer = await ruleTransferTarget(
          tx,
          workspaceId,
          row.accountId,
          outcome.transferAccountId,
        );
        const payeeId = ruleTransfer ? null : (outcome.payeeId ?? row.payeeId);
        let categoryId = row.onBudget ? (outcome.categoryId ?? row.categoryId) : row.categoryId;
        let debt = debtLinks.find((l) => l.categoryId === categoryId);
        // A closed account can't take a transfer: the category stays as it was.
        if (debt?.closed) categoryId = row.categoryId;
        // A transfer rule decides the target; a debt category of another account can't stay.
        if (ruleTransfer) {
          if (debt && debt.accountId !== ruleTransfer) categoryId = null;
          debt = undefined;
        }
        const transferTo = ruleTransfer ?? (debt && !debt.closed ? debt.accountId : null);
        if (!ruleTransfer && payeeId === row.payeeId && categoryId === row.categoryId) continue;
        changes.push({ id: row.id, payeeId, categoryId, transferTo, ruleTransfer, row });
      }

      if (!dryRun) {
        for (const change of changes) {
          await tx
            .update(transactions)
            .set({ payeeId: change.payeeId, categoryId: change.categoryId, updatedAt: new Date() })
            .where(eq(transactions.id, change.id));
          if (change.transferTo) await linkTransfer(tx, workspaceId, change.id, change.transferTo);
        }
      }

      const shown = changes.slice(0, PREVIEW_LIMIT);
      const unique = (values: (string | null)[]) => [
        ...new Set(values.filter((v): v is string => v !== null)),
      ];
      const transferNames = new Map(
        (
          await tx
            .select({ id: accounts.id, name: accounts.name })
            .from(accounts)
            .where(eq(accounts.workspaceId, workspaceId))
        ).map((a) => [a.id, a.name] as const),
      );
      const payeeIds = unique(shown.flatMap((c) => [c.payeeId, c.row.payeeId]));
      const categoryIds = unique(shown.flatMap((c) => [c.categoryId, c.row.categoryId]));
      const payeeNames = new Map(
        payeeIds.length === 0
          ? []
          : (
              await tx
                .select({ id: payees.id, name: payees.name })
                .from(payees)
                .where(inArray(payees.id, payeeIds))
            ).map((p) => [p.id, p.name] as const),
      );
      const categoryNames = new Map(
        categoryIds.length === 0
          ? []
          : (
              await tx
                .select({ id: categories.id, name: categories.name, icon: categories.icon })
                .from(categories)
                .where(inArray(categories.id, categoryIds))
            ).map((p) => [p.id, { name: p.name, icon: p.icon }] as const),
      );
      const side = (
        payeeId: string | null,
        categoryId: string | null,
        transferAccountId: string | null = null,
      ): Side => ({
        payeeName: payeeId ? (payeeNames.get(payeeId) ?? null) : null,
        transferAccountName: transferAccountId
          ? (transferNames.get(transferAccountId) ?? null)
          : null,
        categoryName: categoryId ? (categoryNames.get(categoryId)?.name ?? null) : null,
        categoryIcon: categoryId ? (categoryNames.get(categoryId)?.icon ?? null) : null,
      });
      return {
        matched,
        changed: changes.length,
        transactions: shown.map((c) => ({
          id: c.id,
          date: c.row.date,
          amount: c.row.amount,
          accountName: c.row.accountName,
          before: side(c.row.payeeId, c.row.categoryId),
          after: side(c.payeeId, c.categoryId, c.ruleTransfer),
        })),
      };
    });
  }

  const notFound = { error: "not_found" as const };
  const forbidden = { error: "forbidden" as const };
  const uuid = z.uuid();

  return new Hono<SessionEnv>()
    .use("*", requireAccess)
    .post(
      "/:workspaceId/rules/apply",
      requireWorkspaceRole("viewer"),
      jsonBody(body),
      async (c) => {
        const { scope, dryRun } = c.req.valid("json");
        if (!dryRun && !hasRole(c.get("role"), "editor")) return c.json(forbidden, 403);
        const result = await apply(c.get("workspace").id, null, scope, dryRun);
        if (!result) return c.json(notFound, 404);
        return c.json(result);
      },
    )
    .post(
      "/:workspaceId/rules/:ruleId/apply",
      requireWorkspaceRole("viewer"),
      jsonBody(body),
      async (c) => {
        const { scope, dryRun } = c.req.valid("json");
        if (!dryRun && !hasRole(c.get("role"), "editor")) return c.json(forbidden, 403);
        const ruleId = c.req.param("ruleId");
        if (!uuid.safeParse(ruleId).success) return c.json(notFound, 404);
        const result = await apply(c.get("workspace").id, ruleId, scope, dryRun);
        if (!result) return c.json(notFound, 404);
        return c.json(result);
      },
    );
}
