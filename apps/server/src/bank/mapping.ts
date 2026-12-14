/**
 * Enable Banking → Budget Budget: turns what the API returns into the fields of a transaction
 * (docs/integrations/enable-banking.md#sync). Pure; no database, no network.
 */
import { createHash } from "node:crypto";
import { type MinorUnits, parseDecimal, type RuleSubject } from "@budget-budget/core";
import type { Balance, Transaction } from "../integrations/enable-banking/types.ts";
import { parseRemittance, remittanceText } from "./remittance.ts";

export interface MappedTransaction {
  importId: string;
  /** "YYYY-MM-DD" */
  date: string;
  /** Signed minor units: negative = outflow. */
  amount: MinorUnits;
  /** The counterparty as the bank names it; null when the bank sends none. */
  payee: string | null;
  /** The readable purpose (Verwendungszweck) parsed from the remittance text; shown in the register. */
  memo: string | null;
  /** The full remittance text as the bank sent it (what the memo used to be): rules match this. */
  remittance: string | null;
  /** The bank has reserved it (`PDNG`) but not booked it yet. */
  pending: boolean;
  /** The transaction exactly as received, stored as `import_data`. */
  raw: Transaction;
}

export interface MappingResult {
  mapped: MappedTransaction[];
  /** Entries that are neither booked nor pending (cancelled, …) or carry no usable date. */
  skipped: number;
}

const DATE = /^\d{4}-\d{2}-\d{2}/;

function clean(text: string | null | undefined): string | null {
  const trimmed = text?.replace(/\s+/g, " ").trim();
  return trimmed ? trimmed : null;
}

/** The booking date, else the value date, else the transaction date ("YYYY-MM-DD"). */
export function transactionDate(tx: Transaction): string | null {
  for (const candidate of [tx.booking_date, tx.value_date, tx.transaction_date]) {
    if (candidate && DATE.test(candidate)) return candidate.slice(0, 10);
  }
  return null;
}

/** Signed amount: the API's amount is unsigned, DBIT (money leaving the account) is negative. */
export function signedAmount(tx: Transaction): MinorUnits {
  const value = parseDecimal(tx.transaction_amount.amount, tx.transaction_amount.currency);
  return tx.credit_debit_indicator === "DBIT" ? -Math.abs(value) : Math.abs(value);
}

/** Who the money went to (outflow) or came from (inflow). */
export function counterparty(tx: Transaction): string | null {
  const party = tx.credit_debit_indicator === "DBIT" ? tx.creditor : tx.debtor;
  return clean(party?.name);
}

/**
 * What the memo of an imported transaction was before readable bank texts: the whole remittance
 * text. Still needed for import ids (they hash it), for rules, and to recognize rows whose memo
 * the user has not edited (backfill).
 */
export function legacyMemo(tx: Transaction): string | null {
  return remittanceText(tx);
}

/**
 * What rules look at for an imported transaction: the bank's counterparty name and the full
 * remittance text, not the readable purpose. One definition for the import and for applying
 * rules afterwards.
 */
export function ruleSubject(raw: Transaction, amount: MinorUnits): RuleSubject {
  return { payee: counterparty(raw), memo: legacyMemo(raw), amount };
}

/** The readable memo: the purpose parsed out of the remittance text. */
export function readableMemo(tx: Transaction): string | null {
  return parseRemittance(tx).purpose;
}

/**
 * The bank's own reference if it has one (`entry_reference`, else `transaction_id`), otherwise
 * a hash of the fields that identify the transaction. Banks that send neither can deliver two
 * identical transactions on one day (two coffees), so `occurrence` — how many identical ones
 * came before in the same feed — is part of the hash.
 */
function importIdOf(
  tx: Transaction,
  date: string,
  amount: number,
  payee: string | null,
  memo: string | null,
  occurrence: number,
): string {
  const entryReference = clean(tx.entry_reference);
  if (entryReference) return entryReference;
  const transactionId = clean(tx.transaction_id);
  if (transactionId) return transactionId;
  const digest = createHash("sha256")
    .update(JSON.stringify([date, amount, payee, memo, occurrence]))
    .digest("hex")
    .slice(0, 32);
  return `h:${digest}`;
}

/**
 * Maps a feed (in the order the bank delivered it). Booked (`BOOK`) and pending (`PDNG`)
 * transactions are imported; pending ones usually change their id when booked, so the sync
 * matches them to the booked entry instead of de-duplicating by id (see `reconcilePending`).
 */
export function mapTransactions(feed: readonly Transaction[]): MappingResult {
  const mapped: MappedTransaction[] = [];
  const seen = new Map<string, number>();
  let skipped = 0;
  for (const tx of feed) {
    const date = transactionDate(tx);
    if ((tx.status !== "BOOK" && tx.status !== "PDNG") || date === null) {
      skipped++;
      continue;
    }
    const amount = signedAmount(tx);
    const payee = counterparty(tx);
    // Import ids hash the full remittance text, never the readable memo: changing that would
    // change every hash-based id and duplicate transactions on the next sync.
    const remittance = legacyMemo(tx);
    const key = JSON.stringify([date, amount, payee, remittance]);
    const occurrence = seen.get(key) ?? 0;
    seen.set(key, occurrence + 1);
    mapped.push({
      importId: importIdOf(tx, date, amount, payee, remittance, occurrence),
      date,
      amount,
      payee,
      memo: readableMemo(tx),
      remittance,
      pending: tx.status === "PDNG",
      raw: tx,
    });
  }
  return { mapped, skipped };
}

/**
 * Which balance to show, most preferred first: what the bank has booked (closing booked, interim
 * booked, opening booked) is what a transaction list can reproduce, so those beat expected
 * and available balances.
 */
export const BALANCE_PREFERENCE = [
  "CLBD",
  "ITBD",
  "OPBD",
  "XPCD",
  "PRCD",
  "VALU",
  "CLAV",
  "ITAV",
  "OPAV",
  "FWAV",
  "OTHR",
  "INFO",
] as const;

export interface ChosenBalance {
  amount: MinorUnits;
  type: string;
  /** "YYYY-MM-DD" the bank says the balance is for, if given. */
  referenceDate: string | null;
}

/**
 * The most preferred balance, or null if the bank returned none. The API documents
 * `balance_amount` as unsigned decimal string, but banks send negative values for overdrawn
 * accounts; a leading "-" is honored.
 */
export function chooseBalance(balances: readonly Balance[]): ChosenBalance | null {
  const rank = (type: string) => {
    const index = (BALANCE_PREFERENCE as readonly string[]).indexOf(type);
    return index === -1 ? BALANCE_PREFERENCE.length : index;
  };
  const best = [...balances].sort((a, b) => rank(a.balance_type) - rank(b.balance_type))[0];
  if (!best) return null;
  return {
    amount: parseDecimal(best.balance_amount.amount, best.balance_amount.currency),
    type: best.balance_type,
    referenceDate:
      best.reference_date && DATE.test(best.reference_date)
        ? best.reference_date.slice(0, 10)
        : null,
  };
}
