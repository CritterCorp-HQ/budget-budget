/** Data access for bank import: the budget's Enable Banking application. */
import { queryOptions, useQuery } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { api } from "../../api.ts";

export type BankCredentialsState = InferResponseType<
  (typeof api.budgets)[":budgetId"]["bank"]["credentials"]["$get"],
  200
>;

export const bankRoot = (budgetId: string) => ["budgets", budgetId, "bank"] as const;

/** Whether the budget has an Enable Banking application (`credentials` is null if not) and our redirect URL. */
export const bankCredentialsQuery = (budgetId: string) =>
  queryOptions({
    queryKey: [...bankRoot(budgetId), "credentials"],
    queryFn: async (): Promise<BankCredentialsState> => {
      const res = await api.budgets[":budgetId"].bank.credentials.$get({ param: { budgetId } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    staleTime: 30_000,
  });

export const useBankCredentials = (budgetId: string) => useQuery(bankCredentialsQuery(budgetId));
