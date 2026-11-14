/** Data access for scheduled transactions (docs/adr/0013-scheduled-transactions.md). */
import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import type { InferRequestType, InferResponseType } from "hono/client";
import { api } from "../../api.ts";
import { ApiError } from "../accounts/queries.ts";

const scheduledApi = api.budgets[":budgetId"]["scheduled-transactions"];

export type ScheduleList = InferResponseType<typeof scheduledApi.$get, 200>;
export type ScheduleRow = ScheduleList["scheduledTransactions"][number];
export type ScheduleInput = InferRequestType<typeof scheduledApi.$post>["json"];
export type ScheduleChanges = InferRequestType<
  (typeof scheduledApi)[":scheduleId"]["$patch"]
>["json"];

async function check<R extends Response>(res: R): Promise<R> {
  if (res.ok) return res;
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  throw new ApiError(res.status, body.error);
}

const key = (budgetId: string) => ["budgets", budgetId, "scheduled"] as const;

export const scheduledQuery = (budgetId: string, accountId?: string | undefined) =>
  queryOptions({
    queryKey: [...key(budgetId), { accountId: accountId ?? null }],
    queryFn: async () =>
      (await (
        await check(
          await scheduledApi.$get({
            param: { budgetId },
            query: accountId ? { accountId } : {},
          }),
        )
      ).json()) as ScheduleList,
    staleTime: 30_000,
  });

export function useScheduledMutations(budgetId: string) {
  const client = useQueryClient();
  const done = async () => {
    // Entering an occurrence changes the register, the balances and the review count.
    await Promise.all([
      client.invalidateQueries({ queryKey: key(budgetId) }),
      client.invalidateQueries({ queryKey: ["budgets", budgetId, "transactions"] }),
      client.invalidateQueries({ queryKey: ["budgets", budgetId, "transactions-to-review"] }),
      client.invalidateQueries({ queryKey: ["budgets", budgetId, "accounts"] }),
      client.invalidateQueries({ queryKey: ["budgets", budgetId, "payees"] }),
    ]);
  };
  return {
    create: useMutation({
      mutationFn: async (json: ScheduleInput) =>
        (await check(await scheduledApi.$post({ param: { budgetId }, json }))).json(),
      onSettled: done,
    }),
    update: useMutation({
      mutationFn: async ({ id, ...json }: ScheduleChanges & { id: string }) =>
        (
          await check(
            await scheduledApi[":scheduleId"].$patch({ param: { budgetId, scheduleId: id }, json }),
          )
        ).json(),
      onSettled: done,
    }),
    remove: useMutation({
      mutationFn: async (id: string) =>
        check(await scheduledApi[":scheduleId"].$delete({ param: { budgetId, scheduleId: id } })),
      onSettled: done,
    }),
    skip: useMutation({
      mutationFn: async (id: string) =>
        check(
          await scheduledApi[":scheduleId"].skip.$post({ param: { budgetId, scheduleId: id } }),
        ),
      onSettled: done,
    }),
    enterNow: useMutation({
      mutationFn: async (id: string) =>
        check(
          await scheduledApi[":scheduleId"]["enter-now"].$post({
            param: { budgetId, scheduleId: id },
          }),
        ),
      onSettled: done,
    }),
  };
}
