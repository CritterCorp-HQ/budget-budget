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
import { persisted } from "../../offline/cache.ts";
import type { Repeat } from "../scheduled/frequency.ts";

export type AccountList = InferResponseType<
  (typeof api.workspaces)[":workspaceId"]["accounts"]["$get"],
  200
>;
export type Account = AccountList["accounts"][number];
export type CategoryList = InferResponseType<
  (typeof api.workspaces)[":workspaceId"]["categories"]["$get"],
  200
>;
export type Payee = InferResponseType<
  (typeof api.workspaces)[":workspaceId"]["payees"]["$get"],
  200
>["payees"][number];
export type TagList = InferResponseType<
  (typeof api.workspaces)[":workspaceId"]["tags"]["$get"],
  200
>;
/** A tag of the budget with the number of transactions that carry it. */
export type Tag = TagList["tags"][number];
export type TransactionPage = InferResponseType<
  (typeof api.workspaces)[":workspaceId"]["transactions"]["$get"],
  200
>;
export type TransactionRow = TransactionPage["transactions"][number];

export interface TransactionFilters {
  accountId?: string | undefined;
  /** Only transactions waiting for review (uncategorized or not approved). */
  review?: boolean | undefined;
  q?: string | undefined;
  /** Only transactions with at least one of these tags (ids). */
  tags?: string[] | undefined;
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

const root = (workspaceId: string) => ["workspaces", workspaceId] as const;
const transactionsRoot = (workspaceId: string) => [...root(workspaceId), "transactions"] as const;

// The four queries the new-transaction form needs are kept for offline use (ADR 0030): they run
// even without a connection (`networkMode: "always"`) and then answer from the saved copy.
export const accountsQuery = (workspaceId: string, includeClosed = false) => {
  const queryKey = [...root(workspaceId), "accounts", { includeClosed }];
  return queryOptions({
    queryKey,
    queryFn: () =>
      persisted(queryKey, () =>
        getJson<AccountList>(`/api/workspaces/${workspaceId}/accounts`, { includeClosed }),
      ),
    staleTime: 30_000,
    networkMode: "always",
  });
};

export const entryCategoriesQuery = (workspaceId: string) => {
  const queryKey = [...root(workspaceId), "categories", "list"];
  return queryOptions({
    queryKey,
    queryFn: () =>
      persisted(queryKey, async () =>
        (
          await check(
            await api.workspaces[":workspaceId"].categories.$get({ param: { workspaceId } }),
          )
        ).json(),
      ),
    staleTime: 60_000,
    networkMode: "always",
  });
};

export const payeesQuery = (workspaceId: string) => {
  const queryKey = [...root(workspaceId), "payees"];
  return queryOptions({
    queryKey,
    queryFn: () =>
      persisted(queryKey, async () =>
        (
          await check(await api.workspaces[":workspaceId"].payees.$get({ param: { workspaceId } }))
        ).json(),
      ),
    staleTime: 60_000,
    networkMode: "always",
  });
};

export const tagsQuery = (workspaceId: string) => {
  const queryKey = [...root(workspaceId), "tags"];
  return queryOptions({
    queryKey,
    queryFn: () =>
      persisted(
        queryKey,
        async () =>
          (await (
            await check(await api.workspaces[":workspaceId"].tags.$get({ param: { workspaceId } }))
          ).json()) as TagList,
      ),
    staleTime: 60_000,
    networkMode: "always",
  });
};

/** Without `accountId` the count covers all accounts. */
export const toReviewCountQuery = (workspaceId: string, accountId?: string) =>
  queryOptions({
    queryKey: [...root(workspaceId), "transactions-to-review", accountId ?? "all"],
    queryFn: () =>
      getJson<{ count: number }>(`/api/workspaces/${workspaceId}/transactions/review-count`, {
        accountId,
      }),
    staleTime: 30_000,
  });

export const transactionsQuery = (workspaceId: string, filters: TransactionFilters) =>
  ({
    queryKey: [...transactionsRoot(workspaceId), filters],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }: { pageParam: string | undefined }) =>
      getJson<TransactionPage>(`/api/workspaces/${workspaceId}/transactions`, {
        accountId: filters.accountId,
        review: filters.review || undefined,
        q: filters.q,
        tags: filters.tags?.length ? filters.tags.join(",") : undefined,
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
  workspaceId: string,
  edit: (pages: Pages, filters: TransactionFilters) => Pages,
): Snapshot {
  const snapshot: Snapshot = [];
  for (const [key, data] of client.getQueriesData<Pages>({
    queryKey: transactionsRoot(workspaceId),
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
  /** New entries: a client-generated id the server stores it under, so a repeat is harmless (ADR 0030). */
  id?: string | undefined;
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
  /**
   * The transaction's tags (ids), set through their own endpoint after the save. On an edit,
   * `undefined` leaves the tags alone.
   */
  tagIds?: string[] | undefined;
  /** New entries only: repeat as a schedule (ADR 0013). A future date alone makes a one-off schedule. */
  repeat?: Repeat | null | undefined;
}

function useRefreshAfter(workspaceId: string) {
  const client = useQueryClient();
  return (touchedPayees: boolean, touchedTags = false) => {
    const invalidations = [
      client.invalidateQueries({ queryKey: transactionsRoot(workspaceId) }),
      client.invalidateQueries({ queryKey: [...root(workspaceId), "transactions-to-review"] }),
      client.invalidateQueries({ queryKey: [...root(workspaceId), "accounts"] }),
      // The balance of a loan account feeds its projection.
      client.invalidateQueries({ queryKey: [...root(workspaceId), "loan"] }),
      // The same for the balance and history of an investment or savings account.
      client.invalidateQueries({ queryKey: [...root(workspaceId), "investment"] }),
    ];
    // The tags' usage counts change with the links.
    if (touchedTags) {
      invalidations.push(client.invalidateQueries({ queryKey: tagsQuery(workspaceId).queryKey }));
    }
    // Payees (and what they remember) only change when someone typed a name or picked a category.
    if (touchedPayees) {
      invalidations.push(client.invalidateQueries({ queryKey: payeesQuery(workspaceId).queryKey }));
    }
    return Promise.all(invalidations);
  };
}

/** Looks the typed payee up in the cached list (case-insensitive) so the new row shows its name. */
function findPayee(client: QueryClient, workspaceId: string, name: string | null) {
  if (!name) return null;
  const list: Payee[] = client.getQueryData(payeesQuery(workspaceId).queryKey)?.payees ?? [];
  return list.find((p) => p.name.toLowerCase() === name.toLowerCase()) ?? null;
}

function accountInfo(client: QueryClient, workspaceId: string, accountId: string) {
  for (const [, data] of client.getQueriesData<AccountList>({
    queryKey: [...root(workspaceId), "accounts"],
  })) {
    const found = data?.accounts.find((a) => a.id === accountId);
    if (found) return found;
  }
  return undefined;
}

/** Sets the tags of a transaction: its own endpoint, so nothing else about it changes. */
async function putTags(workspaceId: string, transactionId: string, tagIds: string[]) {
  await check(
    await api.workspaces[":workspaceId"].transactions[":transactionId"].tags.$put({
      param: { workspaceId, transactionId },
      json: { tagIds },
    }),
  );
}

/** The tags of the budget by id, as far as they are cached, alphabetical, for optimistic rows. */
function cachedTags(client: QueryClient, workspaceId: string, ids: readonly string[]) {
  const known = client.getQueryData(tagsQuery(workspaceId).queryKey)?.tags ?? [];
  return ids
    .flatMap((id) => known.find((tag) => tag.id === id) ?? [])
    .map(({ id, name, color }) => ({ id, name, color }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function useCreateTransaction(workspaceId: string) {
  const client = useQueryClient();
  const refresh = useRefreshAfter(workspaceId);
  return useMutation({
    mutationFn: async (input: TransactionInput) => {
      const created = await (
        await check(
          await api.workspaces[":workspaceId"].transactions.$post({
            param: { workspaceId },
            json: {
              ...(input.id && { id: input.id }),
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
      ).json();
      if (input.tagIds?.length) await putTags(workspaceId, created.id, input.tagIds);
      return created;
    },
    onMutate: async (input) => {
      await client.cancelQueries({ queryKey: transactionsRoot(workspaceId) });
      const account = accountInfo(client, workspaceId, input.accountId);
      const transferAccount = input.transferAccountId
        ? accountInfo(client, workspaceId, input.transferAccountId)
        : undefined;
      const payee = input.transferAccountId
        ? null
        : findPayee(client, workspaceId, input.payeeName);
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
        tags: cachedTags(client, workspaceId, input.tagIds ?? []),
        memo: input.memo,
        cleared: "uncleared",
        isTransfer: Boolean(input.transferAccountId),
        transferTransactionId: null,
        transferAccountId: input.transferAccountId,
        transferAccountName: transferAccount?.name ?? null,
        approved: true,
        fromSchedule: false,
        pending: false,
        imported: false,
        interest: false,
        returnBooking: false,
      };
      return editCaches(client, workspaceId, (pages, filters) => {
        if (filters.accountId && filters.accountId !== row.accountId) return pages;
        if (filters.q || filters.tags?.length) return pages; // can't tell cheaply; the refetch decides
        if (filters.review && account?.onBudget === false) return pages;
        return insertRow(pages, row);
      });
    },
    onError: (_error, _input, snapshot) => restore(client, snapshot),
    onSettled: (_data, _error, input) =>
      refresh(Boolean(input.payeeName || input.categoryId), Boolean(input.tagIds?.length)),
  });
}

export function useUpdateTransaction(workspaceId: string) {
  const client = useQueryClient();
  const refresh = useRefreshAfter(workspaceId);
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
      const { payeeName, repeat: _repeat, tagIds, ...rest } = patch;
      const updated = await (
        await check(
          await api.workspaces[":workspaceId"].transactions[":transactionId"].$patch({
            param: { workspaceId, transactionId: id },
            json: {
              ...rest,
              // `payeeName: null` clears the payee; a name finds or creates it.
              ...(payeeName === null && { payeeId: null }),
              ...(payeeName && { payeeName }),
            },
          }),
        )
      ).json();
      if (tagIds !== undefined) await putTags(workspaceId, id, tagIds);
      return updated;
    },
    onMutate: async ({ id, patch }) => {
      await client.cancelQueries({ queryKey: transactionsRoot(workspaceId) });
      return editCaches(client, workspaceId, (pages) =>
        mapRows(pages, (row) => {
          if (row.id !== id) return row;
          const payee =
            patch.payeeName === undefined
              ? undefined
              : findPayee(client, workspaceId, patch.payeeName);
          const account = patch.accountId
            ? accountInfo(client, workspaceId, patch.accountId)
            : undefined;
          const transferAccount = patch.transferAccountId
            ? accountInfo(client, workspaceId, patch.transferAccountId)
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
            ...(patch.tagIds !== undefined && {
              tags: cachedTags(client, workspaceId, patch.tagIds),
            }),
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
      refresh(
        patch.payeeName !== undefined || patch.categoryId !== undefined,
        patch.tagIds !== undefined,
      ),
  });
}

/**
 * Sets a transaction's tags from the list row, without the form. Tags have no effect on the
 * transaction, so this neither approves it nor asks to unlock a reconciled one.
 */
export function useSetTransactionTags(workspaceId: string) {
  const client = useQueryClient();
  const refresh = useRefreshAfter(workspaceId);
  return useMutation({
    mutationFn: async ({ id, tagIds }: { id: string; tagIds: string[] }) =>
      putTags(workspaceId, id, tagIds),
    onMutate: async ({ id, tagIds }) => {
      await client.cancelQueries({ queryKey: transactionsRoot(workspaceId) });
      const tags = cachedTags(client, workspaceId, tagIds);
      return editCaches(client, workspaceId, (pages) =>
        mapRows(pages, (row) => (row.id === id ? { ...row, tags } : row)),
      );
    },
    onError: (_error, _input, snapshot) => restore(client, snapshot),
    onSettled: () => refresh(false, true),
  });
}

/** Approves rows (the check button, or "approve all" in the review filter). */
export function useApproveTransactions(workspaceId: string) {
  const client = useQueryClient();
  const refresh = useRefreshAfter(workspaceId);
  return useMutation({
    mutationFn: async (ids: string[]) =>
      (
        await check(
          await api.workspaces[":workspaceId"].transactions.approve.$post({
            param: { workspaceId },
            json: { ids },
          }),
        )
      ).json(),
    onMutate: async (ids) => {
      await client.cancelQueries({ queryKey: transactionsRoot(workspaceId) });
      const approving = new Set(ids);
      return editCaches(client, workspaceId, (pages) =>
        mapRows(pages, (row) => (approving.has(row.id) ? { ...row, approved: true } : row)),
      );
    },
    onError: (_error, _ids, snapshot) => restore(client, snapshot),
    onSettled: () => refresh(false),
  });
}

export function useDeleteTransaction(workspaceId: string) {
  const client = useQueryClient();
  const refresh = useRefreshAfter(workspaceId);
  return useMutation({
    mutationFn: async ({ id, unlockReconciled }: { id: string; unlockReconciled?: boolean }) => {
      await check(
        await api.workspaces[":workspaceId"].transactions[":transactionId"].$delete({
          param: { workspaceId, transactionId: id },
          ...(unlockReconciled && { query: { unlockReconciled: "true" } }),
        }),
      );
    },
    onMutate: async ({ id }) => {
      await client.cancelQueries({ queryKey: transactionsRoot(workspaceId) });
      return editCaches(client, workspaceId, (pages) =>
        mapRows(pages, (row) => (row.id === id ? null : row)),
      );
    },
    onError: (_error, _id, snapshot) => restore(client, snapshot),
    // The deleted transaction's tag links are gone, which changes the tags' usage counts.
    onSettled: () => refresh(false, true),
  });
}

export function useAccountMutations(workspaceId: string) {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: root(workspaceId) });
  const param = (accountId: string) => ({ workspaceId, accountId });
  const account = api.workspaces[":workspaceId"].accounts;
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
              param: { workspaceId },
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
export function useReorderAccounts(workspaceId: string) {
  const client = useQueryClient();
  const { t } = useTranslation();
  const prefix = [...root(workspaceId), "accounts"];
  const mutation = useMutation({
    mutationFn: async ({ ids }: { ids: string[]; before: AccountsSnapshot }) =>
      check(
        await api.workspaces[":workspaceId"].accounts.reorder.$post({
          param: { workspaceId },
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
