/** Data access for scheduled transactions (docs/adr/0013-scheduled-transactions.md). */
import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import type { InferRequestType, InferResponseType } from "hono/client";
import { api } from "../../api.ts";
import { ApiError } from "../accounts/queries.ts";

const scheduledApi = api.workspaces[":workspaceId"]["scheduled-transactions"];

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

const key = (workspaceId: string) => ["workspaces", workspaceId, "scheduled"] as const;

export const scheduledQuery = (workspaceId: string, accountId?: string | undefined) =>
  queryOptions({
    queryKey: [...key(workspaceId), { accountId: accountId ?? null }],
    queryFn: async () =>
      (await (
        await check(
          await scheduledApi.$get({
            param: { workspaceId },
            query: accountId ? { accountId } : {},
          }),
        )
      ).json()) as ScheduleList,
    staleTime: 30_000,
  });

export function useScheduledMutations(workspaceId: string) {
  const client = useQueryClient();
  const done = async () => {
    // Entering an occurrence changes the register, the balances and the review count.
    await Promise.all([
      client.invalidateQueries({ queryKey: key(workspaceId) }),
      client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "transactions"] }),
      client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "transactions-to-review"] }),
      client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "accounts"] }),
      client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "payees"] }),
    ]);
  };
  return {
    create: useMutation({
      mutationFn: async (json: ScheduleInput) =>
        (await check(await scheduledApi.$post({ param: { workspaceId }, json }))).json(),
      onSettled: done,
    }),
    update: useMutation({
      mutationFn: async ({ id, ...json }: ScheduleChanges & { id: string }) =>
        (
          await check(
            await scheduledApi[":scheduleId"].$patch({
              param: { workspaceId, scheduleId: id },
              json,
            }),
          )
        ).json(),
      onSettled: done,
    }),
    remove: useMutation({
      mutationFn: async (id: string) =>
        check(
          await scheduledApi[":scheduleId"].$delete({ param: { workspaceId, scheduleId: id } }),
        ),
      onSettled: done,
    }),
    skip: useMutation({
      mutationFn: async (id: string) =>
        check(
          await scheduledApi[":scheduleId"].skip.$post({ param: { workspaceId, scheduleId: id } }),
        ),
      onSettled: done,
    }),
    enterNow: useMutation({
      mutationFn: async (id: string) =>
        check(
          await scheduledApi[":scheduleId"]["enter-now"].$post({
            param: { workspaceId, scheduleId: id },
          }),
        ),
      onSettled: done,
    }),
  };
}
