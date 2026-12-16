/** Data access for bank import: the budget's Enable Banking application. */
import { queryOptions, useMutation, useQuery } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { api } from "../../api.ts";

export type BankCredentialsState = InferResponseType<
  (typeof api.workspaces)[":workspaceId"]["bank"]["credentials"]["$get"],
  200
>;

export const bankRoot = (workspaceId: string) => ["workspaces", workspaceId, "bank"] as const;

/** Whether the budget has an Enable Banking application (`credentials` is null if not) and our redirect URL. */
export const bankCredentialsQuery = (workspaceId: string) =>
  queryOptions({
    queryKey: [...bankRoot(workspaceId), "credentials"],
    queryFn: async (): Promise<BankCredentialsState> => {
      const res = await api.workspaces[":workspaceId"].bank.credentials.$get({
        param: { workspaceId },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    staleTime: 30_000,
  });

export const useBankCredentials = (workspaceId: string) =>
  useQuery(bankCredentialsQuery(workspaceId));

export type BankConnections = InferResponseType<
  (typeof api.workspaces)[":workspaceId"]["bank"]["connections"]["$get"],
  200
>;
export type BankConnection = BankConnections["connections"][number];
export type BankAccountRow = BankConnection["bankAccounts"][number];

export const bankConnectionsQuery = (workspaceId: string) =>
  queryOptions({
    queryKey: [...bankRoot(workspaceId), "connections"],
    queryFn: async (): Promise<BankConnections> => {
      const res = await api.workspaces[":workspaceId"].bank.connections.$get({
        param: { workspaceId },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
  });

export const useBankConnections = (workspaceId: string, enabled = true) =>
  useQuery({ ...bankConnectionsQuery(workspaceId), enabled });

/** Connections that expire soon or need attention, for the banner on the budget screen. */
export const bankAttentionQuery = (workspaceId: string) =>
  queryOptions({
    queryKey: [...bankRoot(workspaceId), "attention"],
    queryFn: async () => {
      const res = await api.workspaces[":workspaceId"].bank.attention.$get({
        param: { workspaceId },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    staleTime: 60_000,
  });

export const aspspsQuery = (workspaceId: string, country: string) =>
  queryOptions({
    queryKey: [...bankRoot(workspaceId), "aspsps", country],
    queryFn: async () => {
      const res = await api.workspaces[":workspaceId"].bank.aspsps.$get({
        param: { workspaceId },
        query: { country },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()).aspsps;
    },
    staleTime: 10 * 60_000,
    retry: false,
  });

/** Starts the authorization at the bank and sends the browser there. */
export function useReauthorize(workspaceId: string) {
  return useMutation({
    mutationFn: async (connectionId: string) => {
      const res = await api.workspaces[":workspaceId"].bank.connections[
        ":connectionId"
      ].reauthorize.$post({ param: { workspaceId, connectionId }, json: {} });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { url } = await res.json();
      window.location.assign(url);
    },
  });
}
