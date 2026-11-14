/** Data access for bank import: the budget's Enable Banking application. */
import { queryOptions, useMutation, useQuery } from "@tanstack/react-query";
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

export type BankConnections = InferResponseType<
  (typeof api.budgets)[":budgetId"]["bank"]["connections"]["$get"],
  200
>;
export type BankConnection = BankConnections["connections"][number];
export type BankAccountRow = BankConnection["bankAccounts"][number];

export const bankConnectionsQuery = (budgetId: string) =>
  queryOptions({
    queryKey: [...bankRoot(budgetId), "connections"],
    queryFn: async (): Promise<BankConnections> => {
      const res = await api.budgets[":budgetId"].bank.connections.$get({ param: { budgetId } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
  });

export const useBankConnections = (budgetId: string, enabled = true) =>
  useQuery({ ...bankConnectionsQuery(budgetId), enabled });

/** Connections that expire soon or need attention, for the banner on the budget screen. */
export const bankAttentionQuery = (budgetId: string) =>
  queryOptions({
    queryKey: [...bankRoot(budgetId), "attention"],
    queryFn: async () => {
      const res = await api.budgets[":budgetId"].bank.attention.$get({ param: { budgetId } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    staleTime: 60_000,
  });

export const aspspsQuery = (budgetId: string, country: string) =>
  queryOptions({
    queryKey: [...bankRoot(budgetId), "aspsps", country],
    queryFn: async () => {
      const res = await api.budgets[":budgetId"].bank.aspsps.$get({
        param: { budgetId },
        query: { country },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()).aspsps;
    },
    staleTime: 10 * 60_000,
    retry: false,
  });

/** Starts the authorization at the bank and sends the browser there. */
export function useReauthorize(budgetId: string) {
  return useMutation({
    mutationFn: async (connectionId: string) => {
      const res = await api.budgets[":budgetId"].bank.connections[
        ":connectionId"
      ].reauthorize.$post({ param: { budgetId, connectionId }, json: {} });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { url } = await res.json();
      window.location.assign(url);
    },
  });
}
