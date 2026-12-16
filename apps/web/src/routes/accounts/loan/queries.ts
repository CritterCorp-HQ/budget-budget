/** Data access for the loan screen: the terms of a loan account and what its projection needs. */
import type { BookingFrequency, PaymentMode, RatePeriod } from "@budget-budget/core";
import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { api } from "../../../api.ts";

const loanApi = api.workspaces[":workspaceId"].accounts[":accountId"].loan;

export type LoanView = InferResponseType<(typeof loanApi)["$get"], 200>;
export type LoanTerms = NonNullable<LoanView["terms"]>;

/** What is stored in the loan terms (the request of `PUT .../loan`). */
export interface LoanTermsInput {
  interestRate: number;
  ratePeriod: RatePeriod;
  bookingFrequency: BookingFrequency;
  bookingDay: number;
  autoBooking?: boolean | undefined;
  paymentMode: PaymentMode;
  paymentAmount?: number | null | undefined;
  paymentDay: number;
}

export class LoanApiError extends Error {
  readonly code: string | undefined;
  constructor(status: number, code?: string) {
    super(code ?? `HTTP ${status}`);
    this.code = code;
  }
}

/** Marked with the budget so that every change of the budget's data refreshes it. */
const loanKey = (workspaceId: string, accountId: string) =>
  ["workspaces", workspaceId, "loan", accountId] as const;

export const loanQuery = (workspaceId: string, accountId: string) =>
  queryOptions({
    queryKey: loanKey(workspaceId, accountId),
    queryFn: async () => {
      const res = await loanApi.$get({ param: { workspaceId, accountId } });
      if (!res.ok) throw new LoanApiError(res.status);
      return res.json();
    },
    staleTime: 15_000,
  });

export function useSaveLoanTerms(workspaceId: string, accountId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (terms: LoanTermsInput) => {
      const res = await loanApi.$put({ param: { workspaceId, accountId }, json: terms });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new LoanApiError(res.status, body.error);
      }
      return res.json();
    },
    onSuccess: (view) => client.setQueryData(loanKey(workspaceId, accountId), view),
    onSettled: () => client.invalidateQueries({ queryKey: loanKey(workspaceId, accountId) }),
  });
}
