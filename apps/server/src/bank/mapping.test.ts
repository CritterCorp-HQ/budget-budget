import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Balance, Transaction } from "../integrations/enable-banking/types.ts";
import { chooseBalance, mapTransactions } from "./mapping.ts";

function tx(overrides: Partial<Transaction> = {}): Transaction {
  return {
    entry_reference: "ref-1",
    transaction_amount: { currency: "EUR", amount: "12.50" },
    credit_debit_indicator: "DBIT",
    status: "BOOK",
    booking_date: "2026-03-10",
    creditor: { name: "  REWE   Markt " },
    remittance_information: ["Einkauf", "Karte 1234"],
    ...overrides,
  };
}

const map = (...txs: Transaction[]) => mapTransactions(txs);

describe("mapTransactions", () => {
  it("negates debits, keeps credits positive and uses the creditor/debtor", () => {
    const { mapped } = map(
      tx(),
      tx({
        entry_reference: "ref-2",
        credit_debit_indicator: "CRDT",
        transaction_amount: { currency: "EUR", amount: "1000" },
        debtor: { name: "Arbeitgeber GmbH" },
        creditor: { name: "Ich" },
      }),
    );
    expect(mapped.map((m) => [m.amount, m.payee])).toEqual([
      [-1250, "REWE Markt"],
      [100000, "Arbeitgeber GmbH"],
    ]);
  });

  it("joins remittance lines into the memo and falls back to the note", () => {
    const { mapped } = map(
      tx(),
      tx({ entry_reference: "b", remittance_information: null, note: "Miete" }),
    );
    expect(mapped.map((m) => m.memo)).toEqual(["Einkauf Karte 1234", "Miete"]);
    expect(mapped.map((m) => m.remittance)).toEqual(["Einkauf Karte 1234", "Miete"]);
  });

  it("has no payee or memo when the bank sends none", () => {
    const [m] = map(tx({ creditor: null, remittance_information: [] })).mapped;
    expect(m).toMatchObject({ payee: null, memo: null });
  });

  it("falls back from booking date to value date to transaction date", () => {
    const { mapped } = map(
      tx({ entry_reference: "a", booking_date: null, value_date: "2026-03-02" }),
      tx({ entry_reference: "b", booking_date: null, transaction_date: "2026-03-03" }),
    );
    expect(mapped.map((m) => m.date)).toEqual(["2026-03-02", "2026-03-03"]);
  });

  it("skips entries that are neither booked nor pending or have no date", () => {
    const result = map(
      tx({ entry_reference: "a", status: "PDNG" }),
      tx({ entry_reference: "b", booking_date: null }),
      tx({ entry_reference: "c" }),
      tx({ entry_reference: "d", status: "CNCL" }),
    );
    expect(result.mapped.map((m) => [m.importId, m.pending])).toEqual([
      ["a", true],
      ["c", false],
    ]);
    expect(result.skipped).toBe(2);
  });

  it("prefers entry_reference over transaction_id over a hash", () => {
    const { mapped } = map(
      tx({ entry_reference: "E", transaction_id: "T" }),
      tx({ entry_reference: null, transaction_id: "T2" }),
      tx({ entry_reference: "", transaction_id: null }),
    );
    expect(mapped[0]?.importId).toBe("E");
    expect(mapped[1]?.importId).toBe("T2");
    expect(mapped[2]?.importId).toMatch(/^h:[0-9a-f]{32}$/);
  });

  it("derives stable hashes that differ for different transactions", () => {
    const bare = (o: Partial<Transaction>) => tx({ entry_reference: null, ...o });
    const a = map(bare({})).mapped[0]?.importId;
    expect(map(bare({})).mapped[0]?.importId).toBe(a);
    expect(map(bare({ booking_date: "2026-03-11" })).mapped[0]?.importId).not.toBe(a);
    expect(
      map(bare({ transaction_amount: { currency: "EUR", amount: "12.51" } })).mapped[0]?.importId,
    ).not.toBe(a);
    expect(map(bare({ creditor: { name: "Aldi" } })).mapped[0]?.importId).not.toBe(a);
    expect(map(bare({ remittance_information: ["x"] })).mapped[0]?.importId).not.toBe(a);
  });

  it("keeps hash-based import ids of long remittance texts unchanged", () => {
    const lines = [
      "EREF+ 4711-ABC MREF+ M-2023-001",
      "CRED+ DE98ZZZ09999999999 SVWZ+ Beitrag November",
    ];
    const oldMemo = lines.join(" ");
    // What the importer produced before readable bank texts: the hash over the full text.
    const legacyId = `h:${createHash("sha256")
      .update(JSON.stringify(["2026-03-10", -1250, "REWE Markt", oldMemo, 0]))
      .digest("hex")
      .slice(0, 32)}`;
    const [m] = map(tx({ entry_reference: null, remittance_information: lines })).mapped;
    expect(m?.importId).toBe(legacyId);
    expect(m).toMatchObject({ memo: "Beitrag November", remittance: oldMemo });
  });

  it("gives identical transactions of one feed different hashes", () => {
    const bare = tx({ entry_reference: null });
    const { mapped } = map(bare, bare);
    expect(mapped[0]?.importId).not.toBe(mapped[1]?.importId);
    // ...and the same ones again on the next sync.
    expect(map(bare, bare).mapped.map((m) => m.importId)).toEqual(mapped.map((m) => m.importId));
  });

  it("keeps the raw transaction", () => {
    const raw = tx();
    expect(map(raw).mapped[0]?.raw).toBe(raw);
  });

  it("respects the currency's decimals", () => {
    const [m] = map(tx({ transaction_amount: { currency: "JPY", amount: "500" } })).mapped;
    expect(m?.amount).toBe(-500);
  });
});

describe("chooseBalance", () => {
  const balance = (balance_type: string, amount: string): Balance => ({
    balance_type,
    balance_amount: { currency: "EUR", amount },
  });

  it("prefers booked balances over available ones", () => {
    expect(chooseBalance([balance("ITAV", "5.00"), balance("CLBD", "7.00")])).toMatchObject({
      type: "CLBD",
      amount: 700,
    });
    expect(chooseBalance([balance("XPCD", "1.00"), balance("ITBD", "2.00")])?.type).toBe("ITBD");
  });

  it("falls back to unknown types and returns null without balances", () => {
    expect(chooseBalance([balance("ZZZZ", "3.00")])?.amount).toBe(300);
    expect(chooseBalance([])).toBeNull();
  });

  it("honors negative amounts and reference dates", () => {
    const [b] = [{ ...balance("CLBD", "-20.10"), reference_date: "2026-03-10" }];
    expect(chooseBalance(b ? [b] : [])).toEqual({
      amount: -2010,
      type: "CLBD",
      referenceDate: "2026-03-10",
    });
  });
});
