/** The budget side of a workspace: its main currency (docs/domain/data-model.md#budget-settings). */
import { queryOptions, useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { api } from "./api.ts";

export const budgetSettingsQuery = (workspaceId: string) =>
  queryOptions({
    queryKey: ["workspaces", workspaceId, "budget-settings"],
    queryFn: async () => {
      const res = await api.workspaces[":workspaceId"]["budget-settings"].$get({
        param: { workspaceId },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    staleTime: 5 * 60_000,
  });

/** Currency of the budget in the URL; `EUR` until it is known. */
export function useCurrency(): string {
  const { workspaceId } = useParams({ strict: false }) as { workspaceId?: string };
  const settings = useQuery({
    ...budgetSettingsQuery(workspaceId ?? ""),
    enabled: workspaceId !== undefined,
  });
  return settings.data?.currency ?? "EUR";
}
