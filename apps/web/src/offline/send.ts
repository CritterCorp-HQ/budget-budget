/** Sending one queued entry to the server (the `send` that {@link syncEntries} is given). */
import { isTransientStatus } from "./network.ts";
import type { QueuedEntry, QueueError } from "./queue.ts";
import type { SendResult } from "./sync.ts";

/** The body of `POST /api/workspaces/:workspaceId/transactions` for an entry; its id is the transaction's. */
export function createBody(entry: Pick<QueuedEntry, "id" | "input">) {
  const { input } = entry;
  return {
    id: entry.id,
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
  };
}

async function failure(res: Response): Promise<QueueError> {
  const body = (await res.json().catch(() => ({}))) as { error?: string; field?: string };
  return {
    code: body.error ?? `http_${res.status}`,
    ...(body.field && { field: body.field }),
    status: res.status,
  };
}

/** Maps a response to what the queue does about it; `null` means it was a success. */
async function judge(res: Response): Promise<SendResult | null> {
  if (res.ok) return null;
  if (res.status === 401) return { kind: "unauthorized" };
  if (isTransientStatus(res.status)) return { kind: "retry" };
  return { kind: "rejected", error: await failure(res) };
}

export async function sendEntry(entry: QueuedEntry): Promise<SendResult> {
  const json = { "content-type": "application/json" };
  try {
    // 201: created now. 200: it is there already (an earlier attempt got through): the same.
    const created = await fetch(`/api/workspaces/${entry.workspaceId}/transactions`, {
      method: "POST",
      headers: json,
      body: JSON.stringify(createBody(entry)),
    });
    const problem = await judge(created);
    if (problem) return problem;

    // Tags have their own endpoint; setting them again after a repeated attempt changes nothing.
    const tagIds = entry.input.tagIds ?? [];
    if (tagIds.length > 0) {
      const tagged = await fetch(
        `/api/workspaces/${entry.workspaceId}/transactions/${entry.id}/tags`,
        {
          method: "PUT",
          headers: json,
          body: JSON.stringify({ tagIds }),
        },
      );
      return (await judge(tagged)) ?? { kind: "ok" };
    }
    return { kind: "ok" };
  } catch {
    return { kind: "retry" };
  }
}
