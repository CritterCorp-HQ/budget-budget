/** Data access for the reports (docs/domain/reports.md). */
import type { MonthKey } from "@budget-budget/core";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { api } from "../../api.ts";

const reportsApi = api.budgets[":budgetId"].reports;

export type SpendingReport = InferResponseType<(typeof reportsApi.spending)["$get"], 200>;
export type IncomeExpenseReport = InferResponseType<
  (typeof reportsApi)["income-expense"]["$get"],
  200
>;
export type NetWorthReport = InferResponseType<(typeof reportsApi)["net-worth"]["$get"], 200>;
export type RunwayReport = InferResponseType<(typeof reportsApi)["runway"]["$get"], 200>;

export interface Range {
  from: MonthKey;
  to: MonthKey;
}

async function body<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** Comma-separated; empty = no filter. */
const csv = (ids: readonly string[]) => ids.join(",");
const key = (budgetId: string, name: string, ...rest: unknown[]) =>
  ["budgets", budgetId, "reports", name, ...rest] as const;

export const spendingQuery = (
  budgetId: string,
  range: Range,
  accountIds: readonly string[],
  categoryIds: readonly string[],
) =>
  queryOptions({
    queryKey: key(budgetId, "spending", range, accountIds, categoryIds),
    queryFn: async () =>
      body<SpendingReport>(
        await reportsApi.spending.$get({
          param: { budgetId },
          query: { ...range, accountIds: csv(accountIds), categoryIds: csv(categoryIds) },
        }),
      ),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });

export const incomeExpenseQuery = (budgetId: string, range: Range, accountIds: readonly string[]) =>
  queryOptions({
    queryKey: key(budgetId, "income-expense", range, accountIds),
    queryFn: async () =>
      body<IncomeExpenseReport>(
        await reportsApi["income-expense"].$get({
          param: { budgetId },
          query: { ...range, accountIds: csv(accountIds) },
        }),
      ),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });

export const netWorthQuery = (budgetId: string, range: Range) =>
  queryOptions({
    queryKey: key(budgetId, "net-worth", range),
    queryFn: async () =>
      body<NetWorthReport>(
        await reportsApi["net-worth"].$get({ param: { budgetId }, query: { ...range } }),
      ),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });

export const runwayQuery = (budgetId: string, range: Range, accountIds: readonly string[]) =>
  queryOptions({
    queryKey: key(budgetId, "runway", range, accountIds),
    queryFn: async () =>
      body<RunwayReport>(
        await reportsApi.runway.$get({
          param: { budgetId },
          query: { ...range, accountIds: csv(accountIds) },
        }),
      ),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
