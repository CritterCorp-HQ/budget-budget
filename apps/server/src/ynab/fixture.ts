/**
 * A small but complete YNAB export for tests (amounts in milliunits, as YNAB delivers them).
 * Pinned "today" for the tests is 2026-11-16, so the current month is 2026-11.
 *
 * Account balances (EUR): Girokonto 8040, Tagesgeld 1550, Bargeld 90, Visa 0, Altes Konto 0
 * (closed), Autokredit -9700 (tracking), Depot 5000 (tracking). All figures were worked out by
 * hand from the transactions below, independent of the code under test.
 */
import { type YnabBudget, ynabBudget } from "../integrations/ynab/types.ts";

export const TODAY = "2026-11-16";
export const YNAB_BUDGET_ID = "11111111-1111-4111-8111-111111111111";

const e = (euros: number) => Math.round(euros * 1000);

// Accounts
const CHECK = "acc-check";
const SAVE = "acc-save";
const CASH = "acc-cash";
const CARD = "acc-card";
const OLD = "acc-old";
const LOAN = "acc-loan";
const ASSET = "acc-asset";
const GONE = "acc-gone";

// Categories
const INFLOW = "cat-inflow";
const UNCAT = "cat-uncategorized";
const RENT = "cat-rent";
const POWER = "cat-power";
const CREDIT = "cat-credit";
const FOOD = "cat-food";
const FUEL = "cat-fuel";
const SUBS = "cat-subs";
const HOLIDAY = "cat-holiday";
const OLDCAT = "cat-old";
const VISA = "cat-visa";
const REMOVED = "cat-removed";
const NOGROUP = "cat-nogroup";

const account = (
  id: string,
  name: string,
  type: string,
  balance: number,
  { onBudget = true, closed = false, deleted = false } = {},
) => ({ id, name, type, on_budget: onBudget, closed, deleted, balance: e(balance) });

const payee = (id: string, name: string, transfer: string | null = null, deleted = false) => ({
  id,
  name,
  transfer_account_id: transfer,
  deleted,
});

interface CategoryExtra {
  hidden?: boolean;
  deleted?: boolean;
  internal?: boolean;
  budgeted?: number;
  balance?: number;
  goal_type?: string | null;
  goal_needs_whole_amount?: boolean | null;
  goal_day?: number | null;
  goal_cadence?: number | null;
  goal_cadence_frequency?: number | null;
  goal_target?: number | null;
  goal_target_date?: string | null;
}
const category = (id: string, group: string, name: string, extra: CategoryExtra = {}) => ({
  id,
  category_group_id: group,
  name,
  hidden: extra.hidden ?? false,
  deleted: extra.deleted ?? false,
  internal: extra.internal ?? false,
  budgeted: e(extra.budgeted ?? 0),
  balance: e(extra.balance ?? 0),
  goal_type: extra.goal_type ?? null,
  goal_needs_whole_amount: extra.goal_needs_whole_amount ?? null,
  goal_day: extra.goal_day ?? null,
  goal_cadence: extra.goal_cadence ?? null,
  goal_cadence_frequency: extra.goal_cadence_frequency ?? null,
  goal_target:
    extra.goal_target === undefined || extra.goal_target === null ? null : e(extra.goal_target),
  goal_target_date: extra.goal_target_date ?? null,
});

let counter = 0;
const tx = (
  accountId: string,
  date: string,
  amount: number,
  o: {
    id?: string;
    payee?: string | null;
    category?: string | null;
    memo?: string | null;
    cleared?: string;
    approved?: boolean;
    transferAccount?: string | null;
    transferTx?: string | null;
    deleted?: boolean;
  } = {},
) => ({
  id: o.id ?? `tx-${++counter}`,
  date,
  amount: e(amount),
  memo: o.memo ?? null,
  cleared: o.cleared ?? "cleared",
  approved: o.approved ?? true,
  account_id: accountId,
  payee_id: o.payee ?? null,
  category_id: o.category ?? null,
  transfer_account_id: o.transferAccount ?? null,
  transfer_transaction_id: o.transferTx ?? null,
  deleted: o.deleted ?? false,
});

const sub = (
  id: string,
  transactionId: string,
  amount: number,
  o: {
    category?: string | null;
    memo?: string | null;
    payee?: string | null;
    transferAccount?: string | null;
    deleted?: boolean;
  } = {},
) => ({
  id,
  transaction_id: transactionId,
  amount: e(amount),
  memo: o.memo ?? null,
  payee_id: o.payee ?? null,
  category_id: o.category ?? null,
  transfer_account_id: o.transferAccount ?? null,
  transfer_transaction_id: null,
  deleted: o.deleted ?? false,
});

const scheduled = (
  id: string,
  accountId: string,
  frequency: string,
  dateFirst: string,
  dateNext: string,
  amount: number,
  o: {
    payee?: string | null;
    category?: string | null;
    memo?: string | null;
    transferAccount?: string | null;
    deleted?: boolean;
  } = {},
) => ({
  id,
  date_first: dateFirst,
  date_next: dateNext,
  frequency,
  amount: e(amount),
  memo: o.memo ?? null,
  account_id: accountId,
  payee_id: o.payee ?? null,
  category_id: o.category ?? null,
  transfer_account_id: o.transferAccount ?? null,
  deleted: o.deleted ?? false,
  subtransactions: [],
});

/** The categories of one month: what was assigned and what is available at the month's end. */
function month(
  key: string,
  toBeBudgeted: number,
  values: Record<string, { budgeted: number; balance: number }>,
) {
  return {
    month: key,
    deleted: false,
    to_be_budgeted: e(toBeBudgeted),
    categories: Object.entries(values).map(([id, v]) =>
      category(id, "g-any", id, { budgeted: v.budgeted, balance: v.balance }),
    ),
  };
}

export function ynabFixture(): YnabBudget {
  counter = 0;
  const transactions = [
    // Girokonto
    tx(CHECK, "2026-09-01", 2000, {
      id: "t-start",
      payee: "p-start",
      category: INFLOW,
      cleared: "reconciled",
    }),
    tx(CHECK, "2026-09-05", 3000, { payee: "p-boss", category: INFLOW, cleared: "reconciled" }),
    tx(CHECK, "2026-09-06", -900, {
      payee: "p-landlord",
      category: RENT,
      cleared: "reconciled",
      memo: "Miete September",
    }),
    tx(CHECK, "2026-09-10", -50, { payee: "p-rewe", category: FOOD }),
    // Altes Konto -> Girokonto (both on budget, no categories)
    tx(OLD, "2026-09-01", 50, {
      id: "t-old-start",
      payee: "p-start",
      category: INFLOW,
      cleared: "reconciled",
    }),
    tx(OLD, "2026-09-20", -50, {
      id: "t-old-out",
      payee: "p-t-check",
      transferAccount: CHECK,
      transferTx: "t-old-in",
      cleared: "reconciled",
    }),
    tx(CHECK, "2026-09-20", 50, {
      id: "t-old-in",
      payee: "p-t-old",
      transferAccount: OLD,
      transferTx: "t-old-out",
      cleared: "reconciled",
    }),
    tx(CHECK, "2026-10-05", 3000, { payee: "p-boss", category: INFLOW }),
    tx(CHECK, "2026-10-06", -900, { payee: "p-landlord", category: RENT }),
    // A split: groceries and electricity on one receipt
    tx(CHECK, "2026-10-12", -80, { id: "t-split", payee: "p-rewe" }),
    // Girokonto -> Tagesgeld
    tx(CHECK, "2026-10-15", -500, {
      id: "t-sav-out",
      payee: "p-t-save",
      transferAccount: SAVE,
      transferTx: "t-sav-in",
    }),
    tx(SAVE, "2026-10-15", 500, {
      id: "t-sav-in",
      payee: "p-t-check",
      transferAccount: CHECK,
      transferTx: "t-sav-out",
    }),
    // Girokonto -> Autokredit (tracking): the on-budget half keeps its category
    tx(CHECK, "2026-10-20", -300, {
      id: "t-loan-out",
      payee: "p-t-loan",
      category: CREDIT,
      transferAccount: LOAN,
      transferTx: "t-loan-in",
    }),
    tx(LOAN, "2026-10-20", 300, {
      id: "t-loan-in",
      payee: "p-t-check",
      transferAccount: CHECK,
      transferTx: "t-loan-out",
    }),
    tx(LOAN, "2026-09-01", -10000, { id: "t-loan-start", payee: "p-start" }),
    // November
    tx(CASH, "2026-11-02", -10, { payee: "p-rewe-upper", category: FOOD, memo: "Brötchen" }),
    tx(CHECK, "2026-11-03", -60, {
      payee: "p-fuel",
      category: FUEL,
      cleared: "uncleared",
      approved: false,
    }),
    tx(CARD, "2026-11-04", -40, { payee: "p-fuel", category: FUEL }),
    tx(CHECK, "2026-11-05", 3000, { payee: "p-boss", category: INFLOW }),
    // Girokonto -> Visa (card payment)
    tx(CHECK, "2026-11-06", -70, {
      id: "t-pay-out",
      payee: "p-t-card",
      transferAccount: CARD,
      transferTx: "t-pay-in",
    }),
    tx(CARD, "2026-11-06", 70, {
      id: "t-pay-in",
      payee: "p-t-check",
      transferAccount: CHECK,
      transferTx: "t-pay-out",
    }),
    // A split with a line that is itself a transfer to Tagesgeld
    tx(CHECK, "2026-11-08", -150, { id: "t-split-transfer", payee: "p-rewe" }),
    tx(SAVE, "2026-11-08", 50, {
      id: "t-split-counterpart",
      payee: "p-t-check",
      transferAccount: CHECK,
      transferTx: "t-split-transfer-line",
    }),
    tx(CARD, "2026-11-09", -30, { payee: "p-rewe", category: FOOD }),
    // Opening balances
    tx(SAVE, "2026-09-01", 1000, {
      id: "t-save-start",
      payee: "p-start",
      category: INFLOW,
      cleared: "reconciled",
    }),
    tx(CASH, "2026-09-01", 100, {
      id: "t-cash-start",
      payee: "p-start",
      category: INFLOW,
      cleared: "reconciled",
    }),
    tx(ASSET, "2026-09-01", 5000, { id: "t-asset-start", payee: "p-start" }),
    // Not part of the import
    tx(CHECK, "2026-09-15", -999, { payee: "p-rewe", category: FOOD, deleted: true }),
    tx(GONE, "2026-09-15", -12, { payee: "p-rewe", category: FOOD }),
  ];

  const raw = {
    id: YNAB_BUDGET_ID,
    name: "Haushalt (YNAB)",
    currency_format: { iso_code: "EUR", decimal_digits: 2 },
    accounts: [
      account(CHECK, "Girokonto", "checking", 8040),
      account(SAVE, "Tagesgeld", "savings", 1550),
      account(CASH, "Bargeld", "cash", 90),
      account(CARD, "Visa", "creditCard", 0),
      account(OLD, "Altes Konto", "checking", 0, { closed: true }),
      account(LOAN, "Autokredit", "autoLoan", -9700, { onBudget: false }),
      account(ASSET, "Depot", "otherAsset", 5000, { onBudget: false }),
      account(GONE, "Gelöschtes Konto", "checking", 0, { deleted: true }),
    ],
    payees: [
      payee("p-start", "Starting Balance"),
      payee("p-boss", "Arbeitgeber"),
      payee("p-landlord", "Vermieter"),
      payee("p-rewe", "Rewe"),
      payee("p-rewe-upper", "REWE"),
      payee("p-fuel", "Tankstelle"),
      payee("p-unused", "Nie benutzt"),
      payee("p-deleted", "Gelöscht", null, true),
      payee("p-t-check", "Transfer : Girokonto", CHECK),
      payee("p-t-save", "Transfer : Tagesgeld", SAVE),
      payee("p-t-card", "Transfer : Visa", CARD),
      payee("p-t-loan", "Transfer : Autokredit", LOAN),
      payee("p-t-old", "Transfer : Altes Konto", OLD),
    ],
    category_groups: [
      {
        id: "g-internal",
        name: "Internal Master Category",
        hidden: false,
        internal: true,
        deleted: false,
      },
      { id: "g-fix", name: "Fixkosten", hidden: false, internal: false, deleted: false },
      { id: "g-daily", name: "Alltag", hidden: false, internal: false, deleted: false },
      {
        id: "g-cards",
        name: "Credit Card Payments",
        hidden: false,
        internal: false,
        deleted: false,
      },
      { id: "g-old", name: "Altlasten", hidden: true, internal: false, deleted: false },
      { id: "g-deleted", name: "Gelöschte Gruppe", hidden: false, internal: false, deleted: true },
    ],
    categories: [
      category(INFLOW, "g-internal", "Inflow: Ready to Assign", { internal: true }),
      category(UNCAT, "g-internal", "Uncategorized", { internal: true }),
      category(RENT, "g-fix", "Miete", {
        goal_type: "NEED",
        goal_needs_whole_amount: true,
        goal_cadence: 1,
        goal_cadence_frequency: 1,
        goal_target: 900,
        goal_target_date: "2026-12-01",
      }),
      category(POWER, "g-fix", "Strom", { goal_type: "TB", goal_target: 500 }),
      category(CREDIT, "g-fix", "Kredit", { goal_type: "DEBT", goal_target: 300 }),
      category(FOOD, "g-daily", "Lebensmittel", { goal_type: "MF", goal_target: 250 }),
      category(FUEL, "g-daily", "Tanken", {
        goal_type: "TBD",
        goal_target: 300,
        goal_target_date: "2027-03-01",
      }),
      category(SUBS, "g-daily", "Abos", {
        hidden: true,
        goal_type: "NEED",
        goal_needs_whole_amount: false,
        goal_cadence: 13,
        goal_cadence_frequency: 1,
        goal_target: 120,
        goal_target_date: "2027-01-15",
      }),
      category(HOLIDAY, "g-daily", "Urlaub", {
        goal_type: "NEED",
        goal_needs_whole_amount: true,
        goal_cadence: 0,
        goal_target: 400,
        goal_target_date: "2027-05-01",
      }),
      category(REMOVED, "g-daily", "Aufgelöst", { deleted: true }),
      category(VISA, "g-cards", "Visa"),
      category(OLDCAT, "g-old", "Altlast", {
        goal_type: "NEED",
        goal_needs_whole_amount: false,
        goal_cadence: 99,
        goal_cadence_frequency: 1,
        goal_target: 10,
        goal_target_date: "2026-11-20",
      }),
      category(NOGROUP, "g-missing", "Ohne Gruppe"),
    ],
    months: [
      month("2026-09-01", 0, {
        [RENT]: { budgeted: 900, balance: 0 },
        [FOOD]: { budgeted: 200, balance: 150 },
        [POWER]: { budgeted: 50, balance: 50 },
        [FUEL]: { budgeted: 100, balance: 100 },
        [CREDIT]: { budgeted: 300, balance: 300 },
        [REMOVED]: { budgeted: 10, balance: 10 },
      }),
      month("2026-10-01", 0, {
        [RENT]: { budgeted: 900, balance: 0 },
        [FOOD]: { budgeted: 200, balance: 290 },
        [POWER]: { budgeted: 50, balance: 80 },
        [FUEL]: { budgeted: 100, balance: 200 },
        [CREDIT]: { budgeted: 300, balance: 300 },
      }),
      // The current month. Tanken differs from what this app computes (190 instead of 200),
      // as does Ready to Assign.
      month("2026-11-01", 6800, {
        [INFLOW]: { budgeted: 0, balance: 0 },
        [RENT]: { budgeted: 900, balance: 900 },
        [FOOD]: { budgeted: 250, balance: 400 },
        [POWER]: { budgeted: 50, balance: 130 },
        [FUEL]: { budgeted: 100, balance: 190 },
        [CREDIT]: { budgeted: 0, balance: 300 },
        [SUBS]: { budgeted: 0, balance: 0 },
        [VISA]: { budgeted: 0, balance: 0 },
      }),
      month("2026-12-01", 6800, {
        [RENT]: { budgeted: 900, balance: 1800 },
      }),
    ],
    transactions,
    subtransactions: [
      sub("s-1", "t-split", -60, { category: FOOD, memo: "Essen" }),
      sub("s-2", "t-split", -20, { category: POWER }),
      sub("s-3", "t-split-transfer", -100, { category: FOOD }),
      sub("s-4", "t-split-transfer", -50, { transferAccount: SAVE, memo: "Sparen" }),
      sub("s-gone", "t-split-transfer", -999, { category: FOOD, deleted: true }),
    ],
    scheduled_transactions: [
      scheduled("sc-rent", CHECK, "monthly", "2026-01-01", "2026-12-01", -900, {
        payee: "p-landlord",
        category: RENT,
        memo: "Miete",
      }),
      scheduled("sc-salary", CHECK, "twiceAMonth", "2026-01-01", "2026-12-01", 1500, {
        payee: "p-boss",
        category: INFLOW,
      }),
      scheduled("sc-gym", CHECK, "every4Weeks", "2026-10-23", "2026-11-20", -20, {
        category: FOOD,
      }),
      scheduled("sc-insurance", CHECK, "yearly", "2025-12-31", "2026-12-31", -240, {
        payee: "p-rewe",
      }),
      scheduled("sc-phone", CHECK, "monthly", "2026-01-31", "2026-11-30", -30),
      scheduled("sc-gift", CHECK, "never", "2026-12-24", "2026-12-24", -50, { category: FOOD }),
      scheduled("sc-save", CHECK, "monthly", "2026-11-05", "2026-12-05", -100, {
        payee: "p-t-save",
        transferAccount: SAVE,
        category: FOOD,
      }),
      scheduled("sc-loan", CHECK, "monthly", "2026-10-20", "2026-11-20", -300, {
        payee: "p-t-loan",
        transferAccount: LOAN,
        category: CREDIT,
      }),
      scheduled("sc-split", CHECK, "monthly", "2026-01-15", "2026-11-15", -80),
      scheduled("sc-odd", CHECK, "everyThirdFullMoon", "2026-01-15", "2026-12-15", -5),
      scheduled("sc-other-year", CHECK, "everyOtherYear", "2024-03-01", "2026-03-01", -60),
      scheduled("sc-quarter", CHECK, "every3Months", "2026-02-10", "2026-11-10", -45, {
        payee: "p-fuel",
      }),
      scheduled("sc-gone-account", GONE, "monthly", "2026-01-01", "2026-12-01", -1),
      scheduled("sc-deleted", CHECK, "monthly", "2026-01-01", "2026-12-01", -1, { deleted: true }),
    ].map((s) =>
      s.id === "sc-split"
        ? {
            ...s,
            subtransactions: [
              { id: "ss-1", scheduled_transaction_id: "sc-split", amount: e(-50), deleted: false },
              { id: "ss-2", scheduled_transaction_id: "sc-split", amount: e(-30), deleted: false },
            ],
          }
        : s,
    ),
    scheduled_subtransactions: [
      { id: "ss-1", scheduled_transaction_id: "sc-split", amount: e(-50), deleted: false },
      { id: "ss-2", scheduled_transaction_id: "sc-split", amount: e(-30), deleted: false },
    ],
  };
  // The counterpart of the split's transfer line points at the line.
  const counterpart = raw.transactions.find((t) => t.id === "t-split-counterpart");
  if (counterpart) counterpart.transfer_transaction_id = "s-4";
  return ynabBudget.parse(raw);
}
