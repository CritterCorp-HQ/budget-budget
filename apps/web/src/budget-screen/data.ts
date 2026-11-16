/** Queries, cache helpers and write actions of the budget screen. */
import { currencyExponent, isMonthKey, type MonthKey } from "@budget-budget/core";
import { notifications } from "@mantine/notifications";
import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { applyLayout, type Layout } from "./reorder.ts";

const budgetApi = api.budgets[":budgetId"];

export type MonthData = Success<
  InferResponseType<(typeof budgetApi.months)[":month"]["$get"], 200>
>;
export type CategoryList = InferResponseType<typeof budgetApi.categories.$get, 200>;
export type CategoryGroup = CategoryList["groups"][number];

export const READY_TO_ASSIGN = "ready_to_assign";

const base = (budgetId: string) => ["budgets", budgetId] as const;
const categoriesKey = (budgetId: string) => [...base(budgetId), "categories"] as const;
export const monthsKey = (budgetId: string) => [...base(budgetId), "months"] as const;
export const monthKey = (budgetId: string, month: MonthKey) =>
  [...monthsKey(budgetId), month] as const;

type Success<T> = Exclude<T, { error: string }>;

/** The JSON body of a successful response; throws an `ApiError` otherwise. */
async function body<R extends { ok: boolean; status: number; json(): Promise<unknown> }>(
  res: R,
): Promise<Success<Awaited<ReturnType<R["json"]>>>> {
  const parsed = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, parsed as { error?: string } | null);
  return parsed as Success<Awaited<ReturnType<R["json"]>>>;
}

export class ApiError extends Error {
  readonly status: number;
  readonly body: { error?: string } | null;
  constructor(status: number, body: { error?: string } | null) {
    super(body?.error ?? `HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

export const categoriesQuery = (budgetId: string) =>
  queryOptions({
    queryKey: categoriesKey(budgetId),
    queryFn: async () => body(await budgetApi.categories.$get({ param: { budgetId } })),
  });

export const monthQuery = (budgetId: string, month: MonthKey) =>
  queryOptions({
    queryKey: monthKey(budgetId, month),
    queryFn: async () =>
      body(await budgetApi.months[":month"].$get({ param: { budgetId, month } })),
  });

/** The month the user is in right now (local time), as "YYYY-MM". */
export function currentMonth(now = new Date()): MonthKey {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}` as MonthKey;
}

export function parseMonthParam(value: unknown): MonthKey | undefined {
  return typeof value === "string" && isMonthKey(value) ? value : undefined;
}

/** What an amount field shows while editing: plain decimal in the locale, no grouping or symbol. */
export function plainAmount(amount: number, currency: string, locale: string): string {
  const digits = currencyExponent(currency);
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    useGrouping: false,
  }).format(amount / 10 ** digits);
}

/** Predicts the month summary after assigning `delta` more to a category (optimistic update). */
function withAssigned(data: MonthData, categoryId: string, delta: number): MonthData {
  const row = data.categories[categoryId];
  if (!row) return data;
  const categories = {
    ...data.categories,
    [categoryId]: { ...row, assigned: row.assigned + delta, available: row.available + delta },
  };
  let overspent = 0;
  for (const c of Object.values(categories)) if (c.available < 0) overspent += c.available;
  return {
    ...data,
    categories,
    assigned: data.assigned + delta,
    available: data.available + delta,
    overspent,
    readyToAssign: data.readyToAssign - delta,
  };
}

/** All write actions of the screen. Failures set `error` and reload the affected data. */
export function useBudgetActions(budgetId: string, month: MonthKey) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);

  const setCategories = (list: CategoryList) =>
    queryClient.setQueryData(categoriesKey(budgetId), list);
  /** Other months are stale after a write (carry-over, Ready to Assign); this one is current. */
  const setMonth = (data: MonthData) => {
    queryClient.setQueryData(monthKey(budgetId, month), data);
    void queryClient.invalidateQueries({
      queryKey: monthsKey(budgetId),
      predicate: (q) => q.queryKey[3] !== month,
    });
  };
  const reload = () => queryClient.invalidateQueries({ queryKey: base(budgetId) });
  const onError = (e: unknown) => {
    setError(e instanceof ApiError ? (e.body?.error ?? "error") : "error");
    void reload();
  };
  const cached = (m: MonthKey) => queryClient.getQueryData<MonthData>(monthKey(budgetId, m));

  const assign = useMutation({
    mutationFn: async ({ categoryId, assigned }: { categoryId: string; assigned: number }) =>
      body(
        await budgetApi.months[":month"].categories[":categoryId"].$put({
          param: { budgetId, month, categoryId },
          json: { assigned },
        }),
      ),
    onMutate: async ({ categoryId, assigned }) => {
      await queryClient.cancelQueries({ queryKey: monthKey(budgetId, month) });
      const before = cached(month);
      const current = before?.categories[categoryId]?.assigned;
      if (before && current !== undefined) {
        queryClient.setQueryData(
          monthKey(budgetId, month),
          withAssigned(before, categoryId, assigned - current),
        );
      }
    },
    onSuccess: setMonth,
    onError,
  });

  const move = useMutation({
    mutationFn: async (input: { from: string; to: string; amount: number }) =>
      body(
        await budgetApi.months[":month"].move.$post({ param: { budgetId, month }, json: input }),
      ),
    onSuccess: setMonth,
    onError,
  });

  /** Runs a category-structure write that answers with the new category list. */
  const structure = useMutation({
    mutationFn: async (call: () => Promise<Response>) => (await body(await call())) as CategoryList,
    onSuccess: setCategories,
    onError,
  });

  /**
   * Drag-and-drop writes: the cache shows the new layout at once (synchronously, so the dropped row
   * doesn't flash back), a failure restores the old one with a notification, and a stale order
   * (409) reloads the server's.
   */
  const reorder = useMutation({
    mutationKey: ["reorder-categories", budgetId],
    mutationFn: async ({
      call,
    }: {
      call: () => Promise<Response>;
      before: CategoryList | undefined;
    }) => (await body(await call())) as CategoryList,
    onSuccess: (list) => {
      // A newer drag is still in flight: its own answer will be the final one.
      if (queryClient.isMutating({ mutationKey: ["reorder-categories", budgetId] }) <= 1) {
        setCategories(list);
      }
    },
    onError: (e, { before }) => {
      const stale = e instanceof ApiError && e.status === 409;
      if (before && !stale) setCategories(before);
      notifications.show({
        color: stale ? "yellow" : "red",
        message: t(stale ? "dnd.stale" : "dnd.failed"),
      });
      void queryClient.invalidateQueries({ queryKey: categoriesKey(budgetId) });
    },
  });
  const reorderTo = (layout: Layout, call: () => Promise<Response>) => {
    void queryClient.cancelQueries({ queryKey: categoriesKey(budgetId) });
    const before = queryClient.getQueryData<CategoryList>(categoriesKey(budgetId));
    if (before) setCategories(applyLayout(before, layout));
    reorder.mutate({ call, before });
  };

  const groups = budgetApi["category-groups"];
  return {
    error,
    clearError: () => setError(null),
    assign: (categoryId: string, assigned: number) => assign.mutate({ categoryId, assigned }),
    move: move.mutateAsync,
    moving: move.isPending,
    addGroup: (name: string) =>
      structure.mutate(() => groups.$post({ param: { budgetId }, json: { name } })),
    renameGroup: (groupId: string, name: string) =>
      structure.mutate(() =>
        groups[":groupId"].$patch({ param: { budgetId, groupId }, json: { name } }),
      ),
    hideGroup: (groupId: string, hidden: boolean) =>
      structure.mutate(() =>
        groups[":groupId"].$patch({ param: { budgetId, groupId }, json: { hidden } }),
      ),
    deleteGroup: (groupId: string) =>
      structure.mutate(() => groups[":groupId"].$delete({ param: { budgetId, groupId } })),
    /** Drag and drop: `layout` is the complete new arrangement (optimistic). */
    dropGroup: (layout: Layout) =>
      reorderTo(layout, () =>
        groups.order.$put({ param: { budgetId }, json: { ids: layout.groups } }),
      ),
    dropCategory: (layout: Layout, categoryId: string, groupId: string, moved: boolean) => {
      const ids = layout.categories[groupId] ?? [];
      reorderTo(layout, () =>
        moved
          ? budgetApi.categories[":categoryId"].$patch({
              param: { budgetId, categoryId },
              json: { groupId, position: ids.indexOf(categoryId) },
            })
          : groups[":groupId"].categories.order.$put({
              param: { budgetId, groupId },
              json: { ids },
            }),
      );
    },
    addCategory: (groupId: string, name: string) =>
      structure.mutate(() =>
        budgetApi.categories.$post({ param: { budgetId }, json: { groupId, name } }),
      ),
    renameCategory: (categoryId: string, name: string) =>
      structure.mutate(() =>
        budgetApi.categories[":categoryId"].$patch({
          param: { budgetId, categoryId },
          json: { name },
        }),
      ),
    /** `null` removes the icon. */
    setCategoryIcon: (categoryId: string, icon: string | null) =>
      structure.mutate(() =>
        budgetApi.categories[":categoryId"].$patch({
          param: { budgetId, categoryId },
          json: { icon },
        }),
      ),
    /** Moves the leading emoji of every category name into its icon (whole budget). */
    iconsFromNames: () =>
      structure.mutate(() =>
        budgetApi.categories["icons-from-names"].$post({ param: { budgetId } }),
      ),
    hideCategory: (categoryId: string, hidden: boolean) =>
      structure.mutate(() =>
        budgetApi.categories[":categoryId"].$patch({
          param: { budgetId, categoryId },
          json: { hidden },
        }),
      ),
    moveCategoryToGroup: (categoryId: string, groupId: string) =>
      structure.mutate(() =>
        budgetApi.categories[":categoryId"].$patch({
          param: { budgetId, categoryId },
          json: { groupId },
        }),
      ),
    applyStarter: (language: "de" | "en") =>
      structure.mutate(() =>
        budgetApi.categories.starter.$post({ param: { budgetId }, json: { language } }),
      ),
    /**
     * Links the category to a tracking account (a loan, ADR 0020) or removes the link. Resolves to
     * how many transactions were converted into transfers, or to the server's error code.
     */
    setDebtAccount: async (
      categoryId: string,
      accountId: string | null,
    ): Promise<{ converted: number; adjusted: number } | { error: string }> => {
      const res = await budgetApi.categories[":categoryId"]["debt-account"].$put({
        param: { budgetId, categoryId },
        json: { accountId },
      });
      if (!res.ok) {
        const failure = (await res.json().catch(() => null)) as { error?: string } | null;
        return { error: failure?.error ?? "error" };
      }
      const { converted, adjusted, ...list } = (await res.json()) as CategoryList & {
        converted: number;
        adjusted: number;
      };
      setCategories(list);
      // Transactions, balances and the month summary changed with the conversion.
      await queryClient.invalidateQueries({ queryKey: base(budgetId) });
      return { converted, adjusted };
    },
    /** Resolves to `null` on success, or the server's error code (e.g. `replacement_required`). */
    deleteCategory: async (categoryId: string, replacementId?: string): Promise<string | null> => {
      const res = await budgetApi.categories[":categoryId"].$delete({
        param: { budgetId, categoryId },
        query: replacementId ? { replacementId } : {},
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        return body?.error ?? "error";
      }
      setCategories((await res.json()) as CategoryList);
      // Transactions and assignments may have moved to the replacement.
      await queryClient.invalidateQueries({ queryKey: monthsKey(budgetId) });
      return null;
    },
  };
}
