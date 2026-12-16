/** Data access for the reports (docs/domain/reports.md). */
import type { MonthKey } from "@budget-budget/core";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { api } from "../../api.ts";

const reportsApi = api.workspaces[":workspaceId"].reports;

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
const key = (workspaceId: string, name: string, ...rest: unknown[]) =>
  ["workspaces", workspaceId, "reports", name, ...rest] as const;

export const spendingQuery = (
  workspaceId: string,
  range: Range,
  accountIds: readonly string[],
  categoryIds: readonly string[],
) =>
  queryOptions({
    queryKey: key(workspaceId, "spending", range, accountIds, categoryIds),
    queryFn: async () =>
      body<SpendingReport>(
        await reportsApi.spending.$get({
          param: { workspaceId },
          query: { ...range, accountIds: csv(accountIds), categoryIds: csv(categoryIds) },
        }),
      ),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });

export const incomeExpenseQuery = (
  workspaceId: string,
  range: Range,
  accountIds: readonly string[],
) =>
  queryOptions({
    queryKey: key(workspaceId, "income-expense", range, accountIds),
    queryFn: async () =>
      body<IncomeExpenseReport>(
        await reportsApi["income-expense"].$get({
          param: { workspaceId },
          query: { ...range, accountIds: csv(accountIds) },
        }),
      ),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });

export const netWorthQuery = (workspaceId: string, range: Range) =>
  queryOptions({
    queryKey: key(workspaceId, "net-worth", range),
    queryFn: async () =>
      body<NetWorthReport>(
        await reportsApi["net-worth"].$get({ param: { workspaceId }, query: { ...range } }),
      ),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });

export const runwayQuery = (workspaceId: string, range: Range, accountIds: readonly string[]) =>
  queryOptions({
    queryKey: key(workspaceId, "runway", range, accountIds),
    queryFn: async () =>
      body<RunwayReport>(
        await reportsApi.runway.$get({
          param: { workspaceId },
          query: { ...range, accountIds: csv(accountIds) },
        }),
      ),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
