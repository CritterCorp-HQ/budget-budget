/** Data access for payee and category rules. Server state stays the truth; reordering is optimistic. */
import { notifications } from "@mantine/notifications";
import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import type { InferRequestType, InferResponseType } from "hono/client";
import { useTranslation } from "react-i18next";
import { api } from "../../api.ts";
import { ApiError } from "../accounts/queries.ts";

const rulesApi = api.budgets[":budgetId"].rules;

export type RuleList = InferResponseType<typeof rulesApi.$get, 200>;
export type RuleRow = RuleList["rules"][number];
export type RuleInput = InferRequestType<typeof rulesApi.$post>["json"];
export type RuleChanges = InferRequestType<(typeof rulesApi)[":ruleId"]["$patch"]>["json"];
export type RuleTestInput = InferRequestType<typeof rulesApi.test.$post>["json"];
export type RuleTestResult = InferResponseType<typeof rulesApi.test.$post, 200>;

async function check<R extends Response>(res: R): Promise<R> {
  if (res.ok) return res;
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  throw new ApiError(res.status, body.error);
}

const key = (budgetId: string) => ["budgets", budgetId, "rules"] as const;

export const rulesQuery = (budgetId: string) =>
  queryOptions({
    queryKey: key(budgetId),
    queryFn: async () => (await check(await rulesApi.$get({ param: { budgetId } }))).json(),
    staleTime: 30_000,
  });

export function useRuleMutations(budgetId: string) {
  const client = useQueryClient();
  const { t } = useTranslation();
  const done = async () => {
    await client.invalidateQueries({ queryKey: key(budgetId) });
    // New payee names show up in the payee suggestions.
    await client.invalidateQueries({ queryKey: ["budgets", budgetId, "payees"] });
  };
  return {
    create: useMutation({
      mutationFn: async (json: RuleInput) =>
        (await check(await rulesApi.$post({ param: { budgetId }, json }))).json(),
      onSuccess: done,
    }),
    update: useMutation({
      mutationFn: async ({ id, ...json }: RuleChanges & { id: string }) =>
        (
          await check(await rulesApi[":ruleId"].$patch({ param: { budgetId, ruleId: id }, json }))
        ).json(),
      onSuccess: done,
    }),
    remove: useMutation({
      mutationFn: async (id: string) =>
        check(await rulesApi[":ruleId"].$delete({ param: { budgetId, ruleId: id } })),
      onSuccess: done,
    }),
    test: useMutation({
      // `check` throws for every non-2xx status, so only the success shape is left.
      mutationFn: async (json: RuleTestInput) =>
        (await (
          await check(await rulesApi.test.$post({ param: { budgetId }, json }))
        ).json()) as RuleTestResult,
    }),
    reorder: useReorderRules(budgetId, client, t("dnd.failed")),
  };
}

function useReorderRules(
  budgetId: string,
  client: ReturnType<typeof useQueryClient>,
  failedMessage: string,
) {
  const mutation = useMutation({
    mutationFn: async ({ ids }: { ids: string[]; before: RuleList | undefined }) =>
      check(await rulesApi.reorder.$post({ param: { budgetId }, json: { ids } })),
    onError: (_error, { before }) => {
      client.setQueryData(key(budgetId), before);
      notifications.show({ color: "red", message: failedMessage });
    },
    onSettled: () => client.invalidateQueries({ queryKey: key(budgetId) }),
  });
  return (ids: string[]) => {
    void client.cancelQueries({ queryKey: key(budgetId) });
    const before = client.getQueryData<RuleList>(key(budgetId));
    if (before) {
      const byId = new Map(before.rules.map((r) => [r.id, r]));
      client.setQueryData<RuleList>(key(budgetId), {
        rules: ids.flatMap((id) => byId.get(id) ?? []),
      });
    }
    mutation.mutate({ ids, before });
  };
}
