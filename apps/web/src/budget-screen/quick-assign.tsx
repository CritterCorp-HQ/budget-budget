/**
 * Quick budgeting by history (docs/domain/budgeting.md#quick-budgeting-by-history): the menu items
 * "Schnell zuweisen" for one category, a group or the whole budget, and the data behind them.
 */
import type { MonthKey } from "@budget-budget/core";
import { Button, Menu, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { IconTarget, IconWand } from "@tabler/icons-react";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { type MonthData, monthKey, monthsKey } from "./data.ts";

const budgetApi = api.workspaces[":workspaceId"];

export type Averages = InferResponseType<
  (typeof budgetApi.months)[":month"]["averages"]["$get"],
  200
>;
export type AverageSource = "assigned" | "spent";
export type AveragePeriod = "last3" | "all";

const averagesQuery = (workspaceId: string, month: MonthKey) =>
  queryOptions({
    queryKey: [...monthKey(workspaceId, month), "averages"] as const,
    queryFn: async (): Promise<Averages> => {
      const res = await budgetApi.months[":month"].averages.$get({ param: { workspaceId, month } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
  });

/** The four options, in menu order. */
const OPTIONS: {
  source: AverageSource;
  period: AveragePeriod;
  label:
    | "quickAssign.assignedLast3"
    | "quickAssign.spentLast3"
    | "quickAssign.assignedAll"
    | "quickAssign.spentAll";
}[] = [
  { source: "assigned", period: "last3", label: "quickAssign.assignedLast3" },
  { source: "spent", period: "last3", label: "quickAssign.spentLast3" },
  { source: "assigned", period: "all", label: "quickAssign.assignedAll" },
  { source: "spent", period: "all", label: "quickAssign.spentAll" },
];

/**
 * The history averages of the shown month (loaded when a menu is opened) and the action that sets
 * the assigned amounts to one of them. `categoryIds` omitted = the whole budget's visible categories.
 */
export function useQuickAssign(workspaceId: string, month: MonthKey) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [wantedFor, setWantedFor] = useState<MonthKey | null>(null);
  const query = useQuery({ ...averagesQuery(workspaceId, month), enabled: wantedFor === month });

  return {
    averages: query.data,
    /** Called when a menu with quick assign options opens: loads (or refreshes) the averages. */
    request: () => {
      if (wantedFor === month) void query.refetch();
      else setWantedFor(month);
    },
    assignAverage: async (source: AverageSource, period: AveragePeriod, categoryIds?: string[]) => {
      const res = await budgetApi.months[":month"]["assign-average"].$post({
        param: { workspaceId, month },
        json: { source, period, ...(categoryIds && { categoryIds }) },
      });
      if (!res.ok) {
        notifications.show({ color: "red", message: t("budgetScreen.actionFailed") });
        void queryClient.invalidateQueries({ queryKey: monthsKey(workspaceId) });
        return;
      }
      queryClient.setQueryData(monthKey(workspaceId, month), (await res.json()) as MonthData);
      void queryClient.invalidateQueries({
        queryKey: monthsKey(workspaceId),
        predicate: (q) => q.queryKey[3] !== month,
      });
    },
  };
}

export type QuickAssign = ReturnType<typeof useQuickAssign>;

/** What to assign to: ids of the categories (the list `assignAverage` gets, `undefined` = all). */
interface Scope {
  /** The visible categories the amounts are summed over. */
  ids: readonly string[];
  /** What the request names; omitted for the whole budget (the server picks the visible ones). */
  request?: string[];
}

/** The four average options as menu items, each with the amount it would assign (summed over the scope). */
function AverageItems({
  scope,
  quick,
  money,
}: {
  scope: Scope;
  quick: QuickAssign;
  money: (amount: number) => string;
}) {
  const { t } = useTranslation();
  const { averages } = quick;
  if (!averages) {
    return (
      <Menu.Item disabled>
        <Text size="sm">{t("quickAssign.loading")}</Text>
      </Menu.Item>
    );
  }
  const noHistory = averages.months.all === 0;
  return (
    <>
      {noHistory && <Menu.Label>{t("quickAssign.noHistory")}</Menu.Label>}
      {OPTIONS.map(({ source, period, label }) => {
        let sum = 0;
        for (const id of scope.ids) sum += averages.categories[id]?.[period][source] ?? 0;
        return (
          <Menu.Item
            key={`${source}-${period}`}
            disabled={noHistory || averages.months[period] === 0}
            rightSection={
              !noHistory && (
                <Text size="xs" c="dimmed" ml="md" style={{ fontVariantNumeric: "tabular-nums" }}>
                  {money(sum)}
                </Text>
              )
            }
            onClick={() => void quick.assignAverage(source, period, scope.request)}
          >
            {t(label)}
          </Menu.Item>
        );
      })}
    </>
  );
}

/**
 * Items of a category's or group's "…" menu: assign what the targets need, and the sub menu with
 * the history averages. `needed` is summed over `scope`.
 */
export function QuickAssignItems({
  scope,
  needed,
  onAssignNeeded,
  quick,
  money,
}: {
  scope: Scope;
  needed: number;
  onAssignNeeded: () => void;
  quick: QuickAssign;
  money: (amount: number) => string;
}) {
  const { t } = useTranslation();
  return (
    <>
      {needed > 0 && (
        <Menu.Item leftSection={<IconTarget size={14} />} onClick={onAssignNeeded}>
          {t("targets.assignNeeded", { amount: money(needed) })}
        </Menu.Item>
      )}
      <Menu.Sub>
        <Menu.Sub.Target>
          <Menu.Sub.Item leftSection={<IconWand size={14} />}>
            {t("quickAssign.title")}
          </Menu.Sub.Item>
        </Menu.Sub.Target>
        <Menu.Sub.Dropdown>
          <AverageItems scope={scope} quick={quick} money={money} />
        </Menu.Sub.Dropdown>
      </Menu.Sub>
    </>
  );
}

/** "Schnell zuweisen" in the month header: the average options for all visible categories. */
export function QuickAssignMenu({
  ids,
  quick,
  money,
}: {
  ids: readonly string[];
  quick: QuickAssign;
  money: (amount: number) => string;
}) {
  const { t } = useTranslation();
  return (
    <Menu position="bottom-end" withinPortal onOpen={quick.request}>
      <Menu.Target>
        <Button variant="light" size="xs" leftSection={<IconWand size={14} />}>
          {t("quickAssign.title")}
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        <AverageItems scope={{ ids }} quick={quick} money={money} />
      </Menu.Dropdown>
    </Menu>
  );
}
