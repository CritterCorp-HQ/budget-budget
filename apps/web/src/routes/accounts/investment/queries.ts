/** Data access for the investment screen: the terms of an investment or savings account and its history. */
import type { BookingFrequency, SavingsMode, TargetKind } from "@budget-budget/core";
import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { api } from "../../../api.ts";

const investmentApi = api.workspaces[":workspaceId"].accounts[":accountId"].investment;

export type InvestmentView = InferResponseType<(typeof investmentApi)["$get"], 200>;
export type InvestmentTerms = NonNullable<InvestmentView["terms"]>;

/** What is stored in the investment terms (the request of `PUT .../investment`). */
export interface InvestmentTermsInput {
  expectedReturn: number | null;
  expectedVolatility?: number | null | undefined;
  bookingFrequency: BookingFrequency;
  bookingDay: number;
  autoBooking?: boolean | undefined;
  savingsMode: SavingsMode;
  savingsAmount?: number | null | undefined;
  savingsDay: number;
  savingsGrowth?: number | undefined;
  savingsGrowthMonth?: number | undefined;
  targetKind: TargetKind;
  targetAmount?: number | null | undefined;
  targetDate?: string | null | undefined;
  targetReal?: boolean | undefined;
}

export type WithdrawalPlanInput = NonNullable<InvestmentView["withdrawalPlan"]>;

export class InvestmentApiError extends Error {
  readonly code: string | undefined;
  constructor(status: number, code?: string) {
    super(code ?? `HTTP ${status}`);
    this.code = code;
  }
}

/** Marked with the budget so that every change of the budget's data refreshes it. */
const investmentKey = (workspaceId: string, accountId: string) =>
  ["workspaces", workspaceId, "investment", accountId] as const;

export const investmentQuery = (workspaceId: string, accountId: string) =>
  queryOptions({
    queryKey: investmentKey(workspaceId, accountId),
    queryFn: async () => {
      const res = await investmentApi.$get({ param: { workspaceId, accountId } });
      if (!res.ok) throw new InvestmentApiError(res.status);
      return res.json();
    },
    staleTime: 15_000,
    // The price index arrives in the background.
    refetchInterval: (query) =>
      query.state.dataUpdateCount < 20 && query.state.data?.inflation.status === "loading"
        ? 3000
        : false,
  });

/** Asks the server to try again to fetch the price index of the budget's region. */
export function useRetryInflation(workspaceId: string, accountId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const res = await api.workspaces[":workspaceId"]["budget-settings"].inflation.retry.$post({
        param: { workspaceId },
      });
      if (!res.ok) throw new InvestmentApiError(res.status);
    },
    onSettled: () => client.invalidateQueries({ queryKey: investmentKey(workspaceId, accountId) }),
  });
}

export function useSaveWithdrawalPlan(workspaceId: string, accountId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (plan: WithdrawalPlanInput) => {
      const res = await investmentApi["withdrawal-plan"].$put({
        param: { workspaceId, accountId },
        json: plan,
      });
      if (!res.ok) throw new InvestmentApiError(res.status);
      return res.json();
    },
    onSuccess: (view) => client.setQueryData(investmentKey(workspaceId, accountId), view),
    onSettled: () => client.invalidateQueries({ queryKey: investmentKey(workspaceId, accountId) }),
  });
}

export function useSaveInvestmentTerms(workspaceId: string, accountId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (terms: InvestmentTermsInput) => {
      const res = await investmentApi.$put({ param: { workspaceId, accountId }, json: terms });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new InvestmentApiError(res.status, body.error);
      }
      return res.json();
    },
    onSuccess: (view) => client.setQueryData(investmentKey(workspaceId, accountId), view),
    onSettled: () => client.invalidateQueries({ queryKey: investmentKey(workspaceId, accountId) }),
  });
}
