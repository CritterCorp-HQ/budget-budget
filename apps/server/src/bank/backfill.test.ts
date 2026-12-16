import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { transactions } from "../db/schema.ts";
import type { Transaction } from "../integrations/enable-banking/types.ts";
import { createTestDatabase } from "../test/harness.ts";
import { createWorld, json } from "../test/world.ts";
import { backfillReadableMemos } from "./backfill.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

const LONG = ["EREF+ 4711 MREF+ M-1 CRED+ DE98ZZZ09999999999", "SVWZ+ Beitrag November"];
const OLD_MEMO = LONG.join(" ");

function raw(remittance: string[]): Transaction {
  return {
    entry_reference: "x",
    transaction_amount: { currency: "EUR", amount: "5" },
    credit_debit_indicator: "DBIT",
    status: "BOOK",
    booking_date: "2026-03-01",
    remittance_information: remittance,
  };
}

describe("backfillReadableMemos", () => {
  it("rewrites untouched memos, keeps edited ones and is idempotent", async () => {
    const w = await createWorld(database);
    const { id: accountId } = await json<{ id: string }>(
      await w.owner.post(`/workspaces/${w.home}/accounts`, { name: "Giro", type: "checking" }),
    );
    const row = (importId: string | null, memo: string | null, importData: Transaction | null) => ({
      accountId,
      date: "2026-03-01",
      amount: -500,
      memo,
      importId,
      importData,
    });
    await database.db
      .insert(transactions)
      .values([
        row("untouched", OLD_MEMO, raw(LONG)),
        row("edited", "Mein Text", raw(LONG)),
        row("plain", "Einkauf", raw(["Einkauf"])),
        row("refs-only", "EREF+ 1", raw(["EREF+ 1"])),
        row(null, "Handeingabe", null),
      ]);

    expect(await backfillReadableMemos(database.db)).toBe(2);
    const memos = async () =>
      Object.fromEntries(
        (
          await database.db.select().from(transactions).where(eq(transactions.accountId, accountId))
        ).map((t) => [t.importId ?? "manual", t.memo] as const),
      );
    const expected = {
      untouched: "Beitrag November",
      edited: "Mein Text",
      plain: "Einkauf",
      "refs-only": null,
      manual: "Handeingabe",
    };
    expect(await memos()).toEqual(expected);

    expect(await backfillReadableMemos(database.db)).toBe(0);
    expect(await memos()).toEqual(expected);
  });

  it("handles more rows than one batch", async () => {
    const w = await createWorld(database);
    const { id: accountId } = await json<{ id: string }>(
      await w.owner.post(`/workspaces/${w.home}/accounts`, { name: "Giro", type: "checking" }),
    );
    await database.db.insert(transactions).values(
      Array.from({ length: 1100 }, (_, i) => ({
        accountId,
        date: "2026-03-01",
        amount: -1,
        memo: OLD_MEMO,
        importId: `r${i}`,
        importData: raw(LONG),
      })),
    );
    expect(await backfillReadableMemos(database.db)).toBe(1100);
  });
});
