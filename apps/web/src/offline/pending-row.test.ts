import { describe, expect, it } from "vitest";
import type { Account, TransactionInput } from "../routes/accounts/queries.ts";
import { isTransientError } from "./network.ts";
import { entryToRow, inputFromEdit } from "./pending-row.ts";
import type { QueuedEntry } from "./queue.ts";

const accounts = [
  { id: "acc-1", name: "Giro" },
  { id: "acc-2", name: "Tagesgeld" },
] as Account[];

const entry = (input: Partial<QueuedEntry["input"]> = {}): QueuedEntry => ({
  id: "e1",
  userId: "u1",
  workspaceId: "b1",
  createdAt: 1,
  status: "pending",
  input: {
    accountId: "acc-1",
    date: "2026-12-12",
    amount: -450,
    payeeName: "Bäcker",
    transferAccountId: null,
    categoryId: "cat-1",
    memo: "Brot",
    ...input,
  },
});

const edited = (patch: Partial<TransactionInput> = {}): TransactionInput => ({
  accountId: "acc-1",
  date: "2026-12-12",
  amount: -450,
  payeeName: "Bäcker",
  transferAccountId: null,
  categoryId: "cat-1",
  memo: "Brot",
  repeat: null,
  ...patch,
});

describe("entryToRow", () => {
  it("shows a queued entry as a register row with account names", () => {
    expect(entryToRow(entry(), accounts)).toMatchObject({
      id: "e1",
      accountName: "Giro",
      payeeName: "Bäcker",
      isTransfer: false,
      cleared: "uncleared",
      splits: [],
    });
  });

  it("shows the target account of a transfer instead of a payee", () => {
    const row = entryToRow(entry({ transferAccountId: "acc-2", payeeName: null }), accounts);
    expect(row).toMatchObject({
      isTransfer: true,
      transferAccountId: "acc-2",
      transferAccountName: "Tagesgeld",
      payeeName: null,
    });
  });

  it("carries splits and tag ids", () => {
    const row = entryToRow(
      entry({
        categoryId: null,
        splits: [{ amount: -450, categoryId: "c", memo: "x" }],
        tagIds: ["t1"],
      }),
      accounts,
    );
    expect(row.splits).toHaveLength(1);
    expect(row.tags.map((t) => t.id)).toEqual(["t1"]);
  });
});

describe("inputFromEdit", () => {
  it("takes the edited fields and drops what a queue entry doesn't have", () => {
    expect(
      inputFromEdit(entry(), edited({ amount: -500, memo: "Brötchen", id: "ignored" })),
    ).toEqual({
      accountId: "acc-1",
      date: "2026-12-12",
      amount: -500,
      payeeName: "Bäcker",
      transferAccountId: null,
      categoryId: "cat-1",
      memo: "Brötchen",
    });
  });

  it("keeps the tags when the form didn't send any, and takes changed ones, even none", () => {
    const tagged = entry({ tagIds: ["t1"] });
    expect(inputFromEdit(tagged, edited()).tagIds).toEqual(["t1"]);
    expect(inputFromEdit(tagged, edited({ tagIds: ["t2"] })).tagIds).toEqual(["t2"]);
    expect(inputFromEdit(tagged, edited({ tagIds: [] }))).not.toHaveProperty("tagIds");
  });

  it("dissolves a split when the form says so", () => {
    const split = entry({
      categoryId: null,
      splits: [{ amount: -450, categoryId: "c", memo: "" }],
    });
    expect(inputFromEdit(split, edited({ splits: null }))).not.toHaveProperty("splits");
    expect(
      inputFromEdit(
        split,
        edited({ categoryId: null, splits: [{ amount: -450, categoryId: "d", memo: "" }] }),
      ),
    ).toMatchObject({ splits: [{ categoryId: "d" }] });
  });
});

describe("isTransientError", () => {
  it("is true for lost connections and gateway errors only", () => {
    expect(isTransientError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isTransientError({ status: 502 })).toBe(true);
    expect(isTransientError({ status: 503 })).toBe(true);
    expect(isTransientError({ status: 400 })).toBe(false);
    expect(isTransientError({ status: 500 })).toBe(false);
    expect(isTransientError(new Error("other"))).toBe(false);
  });
});
