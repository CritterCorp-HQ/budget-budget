/**
 * Data access for accounts, transactions and payees: query options and mutations with optimistic
 * cache updates, so entering and editing feels instant. Server state stays the truth: every
 * mutation ends with a refetch, and a failed one rolls the cache back.
 */
import { notifications } from "@mantine/notifications";
import {
  type InfiniteData,
  keepPreviousData,
  type QueryClient,
  queryOptions,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { useTranslation } from "react-i18next";
import { api } from "../../api.ts";
import type { Repeat } from "../scheduled/frequency.ts";

export type AccountList = InferResponseType<
  (typeof api.budgets)[":budgetId"]["accounts"]["$get"],
  200
>;
export type Account = AccountList["accounts"][number];
export type CategoryList = InferResponseType<
  (typeof api.budgets)[":budgetId"]["categories"]["$get"],
  200
>;
export type Payee = InferResponseType<
  (typeof api.budgets)[":budgetId"]["payees"]["$get"],
  200
>["payees"][number];
export type TransactionPage = InferResponseType<
  (typeof api.budgets)[":budgetId"]["transactions"]["$get"],
  200
>;
export type TransactionRow = TransactionPage["transactions"][number];

export interface TransactionFilters {
  accountId?: string | undefined;
  /** Only transactions waiting for review (uncategorized or not approved). */
  review?: boolean | undefined;
  q?: string | undefined;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  constructor(status: number, code?: string) {
    super(code ?? `HTTP ${status}`);
    this.status = status;
    this.code = code;
  }
}

async function check(res: Response) {
  if (res.ok) return res;
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  throw new ApiError(res.status, body.error);
}

/** GET with query parameters (the typed client only knows about path params); undefined is skipped. */
async function getJson<T>(path: string, params: Record<string, string | boolean | undefined>) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, String(value));
  }
  const res = await check(await fetch(`${path}?${search}`));
  return (await res.json()) as T;
}

const root = (budgetId: string) => ["budgets", budgetId] as const;
const transactionsRoot = (budgetId: string) => [...root(budgetId), "transactions"] as const;

export const accountsQuery = (budgetId: string, includeClosed = false) =>
  queryOptions({
    queryKey: [...root(budgetId), "accounts", { includeClosed }],
    queryFn: async () =>
      getJson<AccountList>(`/api/budgets/${budgetId}/accounts`, { includeClosed }),
    staleTime: 30_000,
  });

export const entryCategoriesQuery = (budgetId: string) =>
  queryOptions({
    queryKey: [...root(budgetId), "categories", "list"],
    queryFn: async () =>
      (await check(await api.budgets[":budgetId"].categories.$get({ param: { budgetId } }))).json(),
    staleTime: 60_000,
  });

export const payeesQuery = (budgetId: string) =>
  queryOptions({
    queryKey: [...root(budgetId), "payees"],
    queryFn: async () =>
      (await check(await api.budgets[":budgetId"].payees.$get({ param: { budgetId } }))).json(),
    staleTime: 60_000,
  });

export const toReviewCountQuery = (budgetId: string) =>
  queryOptions({
    queryKey: [...root(budgetId), "transactions-to-review"],
    queryFn: async () =>
      (
        await check(
          await api.budgets[":budgetId"].transactions["review-count"].$get({
            param: { budgetId },
          }),
        )
      ).json(),
    staleTime: 30_000,
  });

export const transactionsQuery = (budgetId: string, filters: TransactionFilters) =>
  ({
    queryKey: [...transactionsRoot(budgetId), filters],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }: { pageParam: string | undefined }) =>
      getJson<TransactionPage>(`/api/budgets/${budgetId}/transactions`, {
        accountId: filters.accountId,
        review: filters.review || undefined,
        q: filters.q,
        cursor: pageParam,
      }),
    getNextPageParam: (last: TransactionPage) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  }) as const;

// --- optimistic cache edits ----------------------------------------------------

type Pages = InfiniteData<TransactionPage, string | undefined>;
type Snapshot = [readonly unknown[], Pages | undefined][];

function editCaches(
  client: QueryClient,
  budgetId: string,
  edit: (pages: Pages, filters: TransactionFilters) => Pages,
): Snapshot {
  const snapshot: Snapshot = [];
  for (const [key, data] of client.getQueriesData<Pages>({
    queryKey: transactionsRoot(budgetId),
  })) {
    snapshot.push([key, data]);
    if (data) client.setQueryData<Pages>(key, edit(data, (key[3] ?? {}) as TransactionFilters));
  }
  return snapshot;
}

const restore = (client: QueryClient, snapshot: Snapshot | undefined) => {
  for (const [key, data] of snapshot ?? []) client.setQueryData(key, data);
};

const mapRows = (pages: Pages, fn: (row: TransactionRow) => TransactionRow | null): Pages => ({
  ...pages,
  pages: pages.pages.map((page) => ({
    ...page,
    transactions: page.transactions.flatMap((row) => fn(row) ?? []),
  })),
});

function insertRow(pages: Pages, row: TransactionRow): Pages {
  const [first, ...rest] = pages.pages;
  if (!first) return pages;
  const last = first.transactions.at(-1);
  // Older than everything loaded so far and more to come: the refetch will place it.
  if (first.nextCursor && last && row.date < last.date) return pages;
  const at = first.transactions.findIndex((existing) => existing.date <= row.date);
  const next = [...first.transactions];
  next.splice(at === -1 ? next.length : at, 0, row);
  return { ...pages, pages: [{ ...first, transactions: next }, ...rest] };
}

export interface TransactionInput {
  accountId: string;
  date: string;
  /** Signed minor units: negative = outflow. */
  amount: number;
  payeeName: string | null;
  /** The other account of a transfer (instead of a payee), or null. */
  transferAccountId: string | null;
  categoryId: string | null;
  /** Lines of a split (ADR 0014). On an edit, null dissolves the split. */
  splits?: { amount: number; categoryId: string | null; memo: string }[] | null | undefined;
  memo: string;
  /** New entries only: repeat as a schedule (ADR 0013). A future date alone makes a one-off schedule. */
  repeat?: Repeat | null | undefined;
}

function useRefreshAfter(budgetId: string) {
  const client = useQueryClient();
  return (touchedPayees: boolean) => {
    const invalidations = [
      client.invalidateQueries({ queryKey: transactionsRoot(budgetId) }),
      client.invalidateQueries({ queryKey: [...root(budgetId), "transactions-to-review"] }),
      client.invalidateQueries({ queryKey: [...root(budgetId), "accounts"] }),
    ];
    // Payees (and what they remember) only change when someone typed a name or picked a category.
    if (touchedPayees) {
      invalidations.push(client.invalidateQueries({ queryKey: payeesQuery(budgetId).queryKey }));
    }
    return Promise.all(invalidations);
  };
}

/** Looks the typed payee up in the cached list (case-insensitive) so the new row shows its name. */
function findPayee(client: QueryClient, budgetId: string, name: string | null) {
  if (!name) return null;
  const list: Payee[] = client.getQueryData(payeesQuery(budgetId).queryKey)?.payees ?? [];
  return list.find((p) => p.name.toLowerCase() === name.toLowerCase()) ?? null;
}

function accountInfo(client: QueryClient, budgetId: string, accountId: string) {
  for (const [, data] of client.getQueriesData<AccountList>({
    queryKey: [...root(budgetId), "accounts"],
  })) {
    const found = data?.accounts.find((a) => a.id === accountId);
    if (found) return found;
  }
  return undefined;
}

export function useCreateTransaction(budgetId: string) {
  const client = useQueryClient();
  const refresh = useRefreshAfter(budgetId);
  return useMutation({
    mutationFn: async (input: TransactionInput) =>
      (
        await check(
          await api.budgets[":budgetId"].transactions.$post({
            param: { budgetId },
            json: {
              accountId: input.accountId,
              date: input.date,
              amount: input.amount,
              cleared: false,
              categoryId: input.categoryId,
              memo: input.memo,
              ...(input.splits?.length && { splits: input.splits }),
              ...(input.transferAccountId
                ? { transferAccountId: input.transferAccountId }
                : input.payeeName && { payeeName: input.payeeName }),
            },
          }),
        )
      ).json(),
    onMutate: async (input) => {
      await client.cancelQueries({ queryKey: transactionsRoot(budgetId) });
      const account = accountInfo(client, budgetId, input.accountId);
      const transferAccount = input.transferAccountId
        ? accountInfo(client, budgetId, input.transferAccountId)
        : undefined;
      const payee = input.transferAccountId ? null : findPayee(client, budgetId, input.payeeName);
      const row: TransactionRow = {
        id: `pending-${crypto.randomUUID()}`,
        accountId: input.accountId,
        accountName: account?.name ?? "",
        date: input.date,
        amount: input.amount,
        payeeId: payee?.id ?? null,
        payeeName: input.transferAccountId ? null : (payee?.name ?? input.payeeName),
        categoryId: input.categoryId,
        splits: (input.splits ?? []).map((line, index) => ({
          id: `pending-${index}`,
          ...line,
          payeeId: null,
          payeeName: null,
        })),
        memo: input.memo,
        cleared: "uncleared",
        isTransfer: Boolean(input.transferAccountId),
        transferTransactionId: null,
        transferAccountId: input.transferAccountId,
        transferAccountName: transferAccount?.name ?? null,
        approved: true,
        fromSchedule: false,
        imported: false,
      };
      return editCaches(client, budgetId, (pages, filters) => {
        if (filters.accountId && filters.accountId !== row.accountId) return pages;
        if (filters.q) return pages; // can't tell cheaply; the refetch decides
        if (filters.review && account?.onBudget === false) return pages;
        return insertRow(pages, row);
      });
    },
    onError: (_error, _input, snapshot) => restore(client, snapshot),
    onSettled: (_data, _error, input) => refresh(Boolean(input.payeeName || input.categoryId)),
  });
}

export function useUpdateTransaction(budgetId: string) {
  const client = useQueryClient();
  const refresh = useRefreshAfter(budgetId);
  return useMutation({
    mutationFn: async ({
      id,
      patch,
    }: {
      id: string;
      patch: Partial<TransactionInput> & {
        /** `true`/`false` toggle; the strings are explicit (needed to unreconcile). */
        cleared?: boolean | "uncleared" | "cleared";
        /** Confirmed by the user: change a reconciled transaction anyway. */
        unlockReconciled?: boolean;
      };
    }) => {
      const { payeeName, repeat: _repeat, ...rest } = patch;
      return (
        await check(
          await api.budgets[":budgetId"].transactions[":transactionId"].$patch({
            param: { budgetId, transactionId: id },
            json: {
              ...rest,
              // `payeeName: null` clears the payee; a name finds or creates it.
              ...(payeeName === null && { payeeId: null }),
              ...(payeeName && { payeeName }),
            },
          }),
        )
      ).json();
    },
    onMutate: async ({ id, patch }) => {
      await client.cancelQueries({ queryKey: transactionsRoot(budgetId) });
      return editCaches(client, budgetId, (pages) =>
        mapRows(pages, (row) => {
          if (row.id !== id) return row;
          const payee =
            patch.payeeName === undefined
              ? undefined
              : findPayee(client, budgetId, patch.payeeName);
          const account = patch.accountId
            ? accountInfo(client, budgetId, patch.accountId)
            : undefined;
          const transferAccount = patch.transferAccountId
            ? accountInfo(client, budgetId, patch.transferAccountId)
            : undefined;
          return {
            ...row,
            ...(patch.transferAccountId !== undefined && {
              isTransfer: patch.transferAccountId !== null,
              transferAccountId: patch.transferAccountId,
              transferAccountName: transferAccount?.name ?? null,
            }),
            approved: true, // any edit confirms the row
            ...(patch.date !== undefined && { date: patch.date }),
            ...(patch.amount !== undefined && { amount: patch.amount }),
            ...(patch.memo !== undefined && { memo: patch.memo }),
            ...(patch.categoryId !== undefined && { categoryId: patch.categoryId }),
            ...(patch.splits !== undefined && {
              splits: (patch.splits ?? []).map((line, index) => ({
                id: `pending-${index}`,
                ...line,
                payeeId: null,
                payeeName: null,
              })),
              ...(patch.splits?.length && { categoryId: null }),
            }),
            ...(patch.accountId !== undefined && {
              accountId: patch.accountId,
              accountName: account?.name ?? row.accountName,
            }),
            ...(patch.payeeName !== undefined && {
              payeeId: payee?.id ?? null,
              payeeName: payee?.name ?? patch.payeeName,
            }),
            ...(patch.transferAccountId && { payeeId: null, payeeName: null }),
            ...(patch.cleared !== undefined &&
              (row.cleared !== "reconciled" ||
                (patch.unlockReconciled === true && patch.cleared !== true)) && {
                cleared:
                  patch.cleared === true || patch.cleared === "cleared"
                    ? ("cleared" as const)
                    : ("uncleared" as const),
              }),
          };
        }),
      );
    },
    onError: (_error, _input, snapshot) => restore(client, snapshot),
    onSettled: (_data, _error, { patch }) =>
      // A transfer also changes the other account's register and both balances (refresh covers it).
      refresh(patch.payeeName !== undefined || patch.categoryId !== undefined),
  });
}

/** Approves rows (the check button, or "approve all" in the review filter). */
export function useApproveTransactions(budgetId: string) {
  const client = useQueryClient();
  const refresh = useRefreshAfter(budgetId);
  return useMutation({
    mutationFn: async (ids: string[]) =>
      (
        await check(
          await api.budgets[":budgetId"].transactions.approve.$post({
            param: { budgetId },
            json: { ids },
          }),
        )
      ).json(),
    onMutate: async (ids) => {
      await client.cancelQueries({ queryKey: transactionsRoot(budgetId) });
      const approving = new Set(ids);
      return editCaches(client, budgetId, (pages) =>
        mapRows(pages, (row) => (approving.has(row.id) ? { ...row, approved: true } : row)),
      );
    },
    onError: (_error, _ids, snapshot) => restore(client, snapshot),
    onSettled: () => refresh(false),
  });
}

export function useDeleteTransaction(budgetId: string) {
  const client = useQueryClient();
  const refresh = useRefreshAfter(budgetId);
  return useMutation({
    mutationFn: async ({ id, unlockReconciled }: { id: string; unlockReconciled?: boolean }) => {
      await check(
        await api.budgets[":budgetId"].transactions[":transactionId"].$delete({
          param: { budgetId, transactionId: id },
          ...(unlockReconciled && { query: { unlockReconciled: "true" } }),
        }),
      );
    },
    onMutate: async ({ id }) => {
      await client.cancelQueries({ queryKey: transactionsRoot(budgetId) });
      return editCaches(client, budgetId, (pages) =>
        mapRows(pages, (row) => (row.id === id ? null : row)),
      );
    },
    onError: (_error, _id, snapshot) => restore(client, snapshot),
    onSettled: () => refresh(false),
  });
}

export function useAccountMutations(budgetId: string) {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: root(budgetId) });
  const param = (accountId: string) => ({ budgetId, accountId });
  const account = api.budgets[":budgetId"].accounts;
  return {
    create: useMutation({
      mutationFn: async (input: {
        name: string;
        type: Account["type"];
        onBudget: boolean;
        startingBalance?: { amount: number; date: string };
      }) =>
        (
          await check(
            await account.$post({
              param: { budgetId },
              json: {
                name: input.name,
                type: input.type,
                onBudget: input.onBudget,
                ...(input.startingBalance && { startingBalance: input.startingBalance }),
              },
            }),
          )
        ).json(),
      onSuccess: refresh,
    }),
    update: useMutation({
      mutationFn: async ({
        id,
        ...json
      }: {
        id: string;
        name?: string;
        type?: Account["type"];
        onBudget?: boolean;
        paymentCategory?: boolean;
      }) => (await check(await account[":accountId"].$patch({ param: param(id), json }))).json(),
      onSuccess: refresh,
    }),
    /** Books the difference to the bank's balance (ADR 0011); `memo` is in the user's language. */
    adjustBalance: useMutation({
      mutationFn: async ({ id, memo }: { id: string; memo: string }) =>
        (
          await check(
            await account[":accountId"]["balance-adjustment"].$post({
              param: param(id),
              json: { memo },
            }),
          )
        ).json(),
      // The new transaction changes balances, the review list and the budget screen.
      onSuccess: refresh,
    }),
    close: useMutation({
      mutationFn: async (id: string) =>
        (await check(await account[":accountId"].close.$post({ param: param(id) }))).json(),
      onSuccess: refresh,
    }),
    reopen: useMutation({
      mutationFn: async (id: string) =>
        (await check(await account[":accountId"].reopen.$post({ param: param(id) }))).json(),
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: async (id: string) => {
        await check(await account[":accountId"].$delete({ param: param(id) }));
      },
      onSuccess: refresh,
    }),
  };
}

/**
 * `ids` take each other's places in `accounts`, all other accounts stay where they are (the same
 * rule the server applies, so a section can be reordered without the closed accounts).
 */
export function reorderedAccounts<T extends { id: string }>(accounts: T[], ids: string[]): T[] {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const queue = ids.flatMap((id) => byId.get(id) ?? []);
  const listed = new Set(ids);
  return accounts.map((a) => (listed.has(a.id) ? (queue.shift() ?? a) : a));
}

type AccountsSnapshot = [readonly unknown[], AccountList | undefined][];

/** Drag-and-drop reordering: the new order shows at once, a failure restores the old one. */
export function useReorderAccounts(budgetId: string) {
  const client = useQueryClient();
  const { t } = useTranslation();
  const prefix = [...root(budgetId), "accounts"];
  const mutation = useMutation({
    mutationFn: async ({ ids }: { ids: string[]; before: AccountsSnapshot }) =>
      check(
        await api.budgets[":budgetId"].accounts.reorder.$post({
          param: { budgetId },
          json: { ids },
        }),
      ),
    onError: (_error, { before }) => {
      for (const [key, data] of before) client.setQueryData(key, data);
      notifications.show({ color: "red", message: t("dnd.failed") });
    },
    onSettled: () => client.invalidateQueries({ queryKey: prefix }),
  });
  return (ids: string[]) => {
    void client.cancelQueries({ queryKey: prefix });
    const before: AccountsSnapshot = [];
    for (const [key, data] of client.getQueriesData<AccountList>({ queryKey: prefix })) {
      before.push([key, data]);
      if (data) {
        client.setQueryData<AccountList>(key, {
          ...data,
          accounts: reorderedAccounts(data.accounts, ids),
        });
      }
    }
    mutation.mutate({ ids, before });
  };
}
