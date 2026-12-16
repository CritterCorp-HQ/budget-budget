/** Write actions for category targets (docs/domain/budgeting.md#targets). */
import type { MonthKey } from "@budget-budget/core";
import { notifications } from "@mantine/notifications";
import { useQueryClient } from "@tanstack/react-query";
import type { InferRequestType } from "hono/client";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { type MonthData, monthKey, monthsKey } from "./data.ts";

const budgetApi = api.workspaces[":workspaceId"];

export type TargetView = NonNullable<MonthData["categories"][string]["target"]>;
export type TargetInput = InferRequestType<
  (typeof budgetApi.categories)[":categoryId"]["target"]["$put"]
>["json"];

export function useTargetActions(workspaceId: string, month: MonthKey) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const reloadMonths = () => queryClient.invalidateQueries({ queryKey: monthsKey(workspaceId) });
  const failed = () => {
    notifications.show({ color: "red", message: t("budgetScreen.actionFailed") });
    void reloadMonths();
  };

  return {
    /** Resolves to true on success. */
    saveTarget: async (categoryId: string, json: TargetInput): Promise<boolean> => {
      const res = await budgetApi.categories[":categoryId"].target.$put({
        param: { workspaceId, categoryId },
        json,
      });
      if (!res.ok) return false;
      await reloadMonths();
      return true;
    },
    removeTarget: async (categoryId: string): Promise<boolean> => {
      const res = await budgetApi.categories[":categoryId"].target.$delete({
        param: { workspaceId, categoryId },
      });
      // 404: already gone.
      if (!res.ok && res.status !== 404) return false;
      await reloadMonths();
      return true;
    },
    /**
     * Assigns what's needed to the given categories, or to all with a target. With
     * `withinAvailable` only Ready to Assign is distributed, top to bottom.
     */
    assignNeeded: async (categoryIds?: string[], withinAvailable?: boolean) => {
      const res = await budgetApi.months[":month"]["assign-needed"].$post({
        param: { workspaceId, month },
        json: { ...(categoryIds && { categoryIds }), ...(withinAvailable && { withinAvailable }) },
      });
      if (!res.ok) return failed();
      queryClient.setQueryData(monthKey(workspaceId, month), (await res.json()) as MonthData);
      void queryClient.invalidateQueries({
        queryKey: monthsKey(workspaceId),
        predicate: (q) => q.queryKey[3] !== month,
      });
    },
  };
}
