/** Pure helpers for showing and editing queued entries as register rows. */
import type { Account, TransactionInput, TransactionRow } from "../routes/accounts/queries.ts";
import type { QueuedEntry, QueuedInput } from "./queue.ts";

/** A queued entry as a register row, which is what the entry form edits (`id` stays the entry's). */
export function entryToRow(entry: QueuedEntry, accounts: readonly Account[]): TransactionRow {
  const { input } = entry;
  const name = (id: string | null) => accounts.find((a) => a.id === id)?.name ?? null;
  return {
    id: entry.id,
    accountId: input.accountId,
    accountName: name(input.accountId) ?? "",
    date: input.date,
    amount: input.amount,
    payeeId: null,
    payeeName: input.transferAccountId ? null : (input.payeeName ?? null),
    categoryId: input.categoryId,
    splits: (input.splits ?? []).map((line, index) => ({
      id: `pending-${index}`,
      ...line,
      payeeId: null,
      payeeName: null,
    })),
    // Tags are shown by id only once the server knows them; the form picks them from the cache.
    tags: (input.tagIds ?? []).map((id) => ({ id, name: "", color: "#868e96" })),
    memo: input.memo,
    cleared: "uncleared",
    isTransfer: Boolean(input.transferAccountId),
    transferTransactionId: null,
    transferAccountId: input.transferAccountId,
    transferAccountName: name(input.transferAccountId),
    approved: true,
    fromSchedule: false,
    pending: false,
    imported: false,
    interest: false,
    returnBooking: false,
  };
}

/**
 * What the entry form returns in edit mode becomes the entry's new content. The form leaves the
 * tags out when they didn't change, and sends `splits: null` when a split was dissolved.
 */
export function inputFromEdit(entry: QueuedEntry, edited: TransactionInput): QueuedInput {
  const { repeat: _repeat, id: _id, splits, tagIds, ...rest } = edited;
  const keptTags = tagIds ?? entry.input.tagIds;
  return {
    ...rest,
    ...(splits?.length && { splits }),
    ...(keptTags?.length && { tagIds: keptTags }),
  };
}
