/**
 * YNAB budget export -> import plan (docs/integrations/ynab.md, ADR 0017).
 *
 * Pure: no database, no network, no clock (`today` and the id generator are injected). The plan
 * holds rows with their final ids, so the writer can insert in batches without reading anything
 * back. Whatever has no counterpart in this app is left out and listed in `items`; anything that
 * would make the result wrong (an amount that doesn't convert exactly, a split that doesn't add
 * up, balances that differ from YNAB's) throws a `YnabMappingError` instead.
 */
import { randomUUID } from "node:crypto";
import {
  currencyExponent,
  occurrencesThrough,
  splitLeadingEmoji,
  transferCategoryAllowed,
  validateSplit,
} from "@budget-budget/core";
import type {
  YnabAccount,
  YnabBudget,
  YnabCategory,
  YnabScheduledTransaction,
  YnabSubtransaction,
  YnabTransaction,
} from "../integrations/ynab/types.ts";
import { mapGoal, type PlanTargetDefinition } from "./goals.ts";

/** Name of the group holding card payment categories (same as `PAYMENT_GROUP_NAME`, ADR 0016). */
const PAYMENT_GROUP_NAME = "Kreditkartenzahlungen";

export class YnabMappingError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "YnabMappingError";
    this.code = code;
  }
}

export type ItemLevel = "skipped" | "adjusted" | "info";

/** What the report says about one thing that was not imported 1:1. `code` is translated by the UI. */
export const ITEM_LEVELS = {
  account_type_unknown: "adjusted",
  category_without_group: "skipped",
  category_unknown: "adjusted",
  category_dropped: "adjusted",
  transfer_unlinked: "adjusted",
  transfer_split_counterpart: "adjusted",
  split_transfer_line: "adjusted",
  split_single_line: "info",
  split_in_tracking_account: "adjusted",
  assignment_removed_category: "skipped",
  scheduled_twice_a_month: "skipped",
  scheduled_split: "skipped",
  scheduled_frequency_unknown: "skipped",
  scheduled_account_missing: "skipped",
  scheduled_transfer_unlinked: "adjusted",
  scheduled_due: "info",
  debt_link_skipped: "info",
  goal_unsupported: "skipped",
  goal_incomplete: "skipped",
} as const satisfies Record<string, ItemLevel>;

export type ItemCode = keyof typeof ITEM_LEVELS;

export interface ReportItem {
  code: ItemCode;
  level: ItemLevel;
  /** Which thing it is about, e.g. "2026-03-01 · Checking · Rewe". Not translated. */
  subject: string;
  detail?: string | undefined;
}

export interface PlanAccount {
  id: string;
  name: string;
  type: "checking" | "savings" | "credit_card" | "cash" | "loan" | "investment" | "other";
  onBudget: boolean;
  closed: boolean;
  sortOrder: number;
}
export interface PlanGroup {
  id: string;
  name: string;
  sortOrder: number;
  hidden: boolean;
}
export interface PlanCategory {
  id: string;
  groupId: string;
  name: string;
  /** Emoji split off the start of the YNAB name. */
  icon: string | null;
  sortOrder: number;
  hidden: boolean;
  paymentAccountId: string | null;
  /** The tracking account of a debt category (ADR 0020). */
  debtAccountId: string | null;
}
export interface PlanPayee {
  id: string;
  name: string;
}
export interface PlanAssignment {
  categoryId: string;
  /** First day of the month. */
  month: string;
  assigned: number;
}
export interface PlanSplitLine {
  amount: number;
  categoryId: string | null;
  memo: string | null;
  payeeId: string | null;
  sortOrder: number;
}
export interface PlanTransaction {
  id: string;
  accountId: string;
  date: string;
  amount: number;
  payeeId: string | null;
  categoryId: string | null;
  memo: string | null;
  cleared: "uncleared" | "cleared" | "reconciled";
  approved: boolean;
  startingBalance: boolean;
  /** The other half of a transfer; both halves reference each other. */
  transferTransactionId: string | null;
  splits: PlanSplitLine[];
}
export interface PlanSchedule {
  accountId: string;
  transferAccountId: string | null;
  nextDate: string;
  anchorDate: string;
  frequencyUnit: "once" | "day" | "week" | "month" | "year";
  frequencyInterval: number;
  amount: number;
  payeeId: string | null;
  categoryId: string | null;
  memo: string | null;
}
export type PlanTarget = { categoryId: string } & PlanTargetDefinition;

export interface ImportCounts {
  accounts: number;
  closedAccounts: number;
  categoryGroups: number;
  categories: number;
  paymentCategories: number;
  debtCategories: number;
  payees: number;
  assignments: number;
  transactions: number;
  transfers: number;
  splitTransactions: number;
  splitLines: number;
  scheduledTransactions: number;
  targets: number;
}

export interface ImportPlan {
  budget: { name: string; currency: string; incomeCategoryId: string };
  accounts: PlanAccount[];
  groups: PlanGroup[];
  categories: PlanCategory[];
  payees: PlanPayee[];
  assignments: PlanAssignment[];
  transactions: PlanTransaction[];
  schedules: PlanSchedule[];
  targets: PlanTarget[];
  /** YNAB's numbers, for the checks after writing. */
  expected: {
    accountBalances: { accountId: string; name: string; balance: number }[];
    /** The month the available amounts are compared in (`YYYY-MM`), or null if YNAB has none. */
    month: string | null;
    available: { categoryId: string; name: string; groupName: string; available: number }[];
    readyToAssign: number | null;
  };
  counts: ImportCounts;
  items: ReportItem[];
  /** The id the plan's accounts etc. were generated for, by ynab id (for tests and debugging). */
  idOf: ReadonlyMap<string, string>;
}

export interface MapOptions {
  /** Today (`YYYY-MM-DD`): the current month for the comparison, defaults for goals. */
  today: string;
  /** Name of the new budget; defaults to YNAB's. */
  name?: string | undefined;
  /** Overrides `currency_format.iso_code` (which YNAB may leave out). */
  currency?: string | undefined;
  newId?: (() => string) | undefined;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const STARTING_BALANCE = "starting balance";
const PAYMENT_GROUP = /^credit card payments$/i;
const INFLOW = /^inflow:|ready to assign/i;
const INTERNAL_GROUP = /^internal master category$/i;
const INFLOW_EXACT = /^inflow: ready to assign$/i;

/** A leading emoji becomes the icon; a card's payment category keeps its name (matched by it). */
function nameAndIcon(name: string, paymentAccountId: string | null) {
  const split = paymentAccountId ? null : splitLeadingEmoji(name);
  return { icon: split?.icon ?? null, name: split?.name ?? name };
}

function assertDate(value: string, what: string): string {
  if (!DATE.test(value) || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) {
    throw new YnabMappingError("invalid_date", `${what}: "${value}" is not a calendar date`);
  }
  return value;
}

const text = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
};

const ACCOUNT_TYPES: Record<string, PlanAccount["type"]> = {
  checking: "checking",
  savings: "savings",
  cash: "cash",
  creditCard: "credit_card",
  lineOfCredit: "credit_card",
  otherAsset: "other",
  mortgage: "loan",
  autoLoan: "loan",
  studentLoan: "loan",
  personalLoan: "loan",
  medicalDebt: "loan",
  otherDebt: "loan",
  otherLiability: "loan",
};

const FREQUENCIES: Record<
  string,
  { unit: PlanSchedule["frequencyUnit"]; interval: number } | undefined
> = {
  never: { unit: "once", interval: 1 },
  daily: { unit: "day", interval: 1 },
  weekly: { unit: "week", interval: 1 },
  everyOtherWeek: { unit: "week", interval: 2 },
  every4Weeks: { unit: "week", interval: 4 },
  monthly: { unit: "month", interval: 1 },
  everyOtherMonth: { unit: "month", interval: 2 },
  every3Months: { unit: "month", interval: 3 },
  every4Months: { unit: "month", interval: 4 },
  twiceAYear: { unit: "month", interval: 6 },
  yearly: { unit: "year", interval: 1 },
  everyOtherYear: { unit: "year", interval: 2 },
};

/** Milliunits to minor units of a currency with `exponent` decimals; refuses to round. */
export function milliToMinor(milli: number, exponent: number, what: string): number {
  let minor: number;
  if (exponent <= 3) {
    const divisor = 10 ** (3 - exponent);
    if (milli % divisor !== 0) {
      throw new YnabMappingError(
        "amount_not_exact",
        `${what}: ${milli / 1000} cannot be expressed exactly with ${exponent} decimals`,
      );
    }
    minor = milli / divisor + 0; // + 0 turns -0 into 0
  } else {
    minor = milli * 10 ** (exponent - 3) + 0;
  }
  if (!Number.isSafeInteger(minor)) {
    throw new YnabMappingError("amount_too_large", `${what}: amount is too large`);
  }
  return minor;
}

class Items {
  readonly list: ReportItem[] = [];

  add(code: ItemCode, subject: string, detail?: string) {
    this.list.push({ code, level: ITEM_LEVELS[code], subject, detail });
  }
}

export function mapYnabBudget(src: YnabBudget, options: MapOptions): ImportPlan {
  const newId = options.newId ?? randomUUID;
  const items = new Items();

  const currency = (options.currency ?? src.currency_format?.iso_code ?? "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new YnabMappingError("currency_unknown", "The budget's currency is unknown.");
  }
  let exponent: number;
  try {
    exponent = currencyExponent(currency);
  } catch {
    throw new YnabMappingError("currency_unknown", `Unknown currency ${currency}.`);
  }
  const money = (milli: number, what: string) => milliToMinor(milli, exponent, what);

  const name = (options.name ?? src.name).trim().slice(0, 100) || "YNAB";
  const incomeCategoryId = newId();

  // --- Accounts ----------------------------------------------------------------------------
  const accountRows = src.accounts.filter((a) => !a.deleted);
  const accounts: PlanAccount[] = [];
  const accountOf = new Map<string, PlanAccount & { ynab: YnabAccount }>();
  for (const [index, a] of accountRows.entries()) {
    let type = ACCOUNT_TYPES[a.type];
    if (!type) {
      items.add("account_type_unknown", a.name, a.type);
      type = "other";
    }
    const account = {
      id: newId(),
      name: a.name.trim() || "?",
      type,
      onBudget: a.on_budget,
      closed: a.closed,
      sortOrder: index,
    };
    accounts.push(account);
    accountOf.set(a.id, { ...account, ynab: a });
  }

  // --- Categories --------------------------------------------------------------------------
  const activeGroups = src.category_groups.filter((g) => !g.deleted);
  const groupById = new Map(activeGroups.map((g) => [g.id, g]));
  const categoriesByGroup = new Map<string, YnabCategory[]>();
  for (const c of src.categories) {
    if (c.deleted) continue;
    const list = categoriesByGroup.get(c.category_group_id) ?? [];
    list.push(c);
    categoriesByGroup.set(c.category_group_id, list);
  }

  const cards = new Map<string, string>(); // lower-case name -> account id of on-budget cards
  for (const a of accountOf.values()) {
    if (a.type === "credit_card" && a.onBudget) cards.set(a.name.toLowerCase(), a.id);
  }
  const matchesCard = (c: YnabCategory) => cards.has(c.name.trim().toLowerCase());
  const isPaymentGroup = (groupId: string) => {
    const group = groupById.get(groupId);
    if (!group) return false;
    const list = categoriesByGroup.get(groupId) ?? [];
    return PAYMENT_GROUP.test(group.name.trim()) || (list.length > 0 && list.every(matchesCard));
  };

  /** ynab category id -> our id, or null for categories that become "uncategorized". */
  const categoryOf = new Map<string, string | null>();
  const groups: PlanGroup[] = [];
  const categories: PlanCategory[] = [];
  const categoryInfo = new Map<string, { name: string; groupName: string; ynab: YnabCategory }>();
  const usedCards = new Set<string>();

  for (const g of activeGroups) {
    const list = categoriesByGroup.get(g.id) ?? [];
    const paymentGroup = isPaymentGroup(g.id);
    if ((g.internal || INTERNAL_GROUP.test(g.name.trim())) && !paymentGroup) {
      for (const c of list) {
        categoryOf.set(c.id, INFLOW.test(c.name.trim()) ? incomeCategoryId : null);
      }
      continue;
    }
    const groupName = PAYMENT_GROUP.test(g.name.trim()) ? PAYMENT_GROUP_NAME : g.name.trim() || "?";
    const group: PlanGroup = {
      id: newId(),
      name: groupName,
      sortOrder: groups.length,
      hidden: g.hidden,
    };
    groups.push(group);
    for (const c of list) {
      if (c.internal || INFLOW_EXACT.test(c.name.trim())) {
        categoryOf.set(c.id, INFLOW.test(c.name.trim()) ? incomeCategoryId : null);
        continue;
      }
      const cardId = paymentGroup ? cards.get(c.name.trim().toLowerCase()) : undefined;
      const paymentAccountId = cardId && !usedCards.has(cardId) ? cardId : null;
      if (paymentAccountId) usedCards.add(paymentAccountId);
      const category: PlanCategory = {
        id: newId(),
        groupId: group.id,
        ...nameAndIcon(c.name.trim() || "?", paymentAccountId),
        sortOrder: categories.filter((x) => x.groupId === group.id).length,
        hidden: c.hidden,
        paymentAccountId,
        debtAccountId: null,
      };
      categories.push(category);
      categoryOf.set(c.id, category.id);
      categoryInfo.set(category.id, { name: category.name, groupName: group.name, ynab: c });
    }
  }
  for (const c of src.categories) {
    if (c.deleted || categoryOf.has(c.id)) continue;
    // Not deleted but its group is gone.
    items.add("category_without_group", c.name);
    categoryOf.set(c.id, null);
  }
  // An income category present in the export under another name (no internal group): the
  // inflow category is found by its name wherever it is.
  const mapCategory = (ynabId: string | null | undefined, subject: string): string | null => {
    if (!ynabId) return null;
    if (categoryOf.has(ynabId)) return categoryOf.get(ynabId) ?? null;
    items.add("category_unknown", subject);
    return null;
  };

  // --- Payees ------------------------------------------------------------------------------
  const payeeById = new Map(src.payees.filter((p) => !p.deleted).map((p) => [p.id, p]));
  const payees: PlanPayee[] = [];
  const payeeIdByName = new Map<string, string>();
  /** The payee for a YNAB payee id; null for none, transfer payees and nameless ones. */
  const payeeOf = (ynabId: string | null | undefined): string | null => {
    if (!ynabId) return null;
    const p = payeeById.get(ynabId);
    const payeeName = text(p?.name);
    if (!p || p.transfer_account_id || !payeeName) return null;
    const key = payeeName.toLowerCase();
    let id = payeeIdByName.get(key);
    if (!id) {
      id = newId();
      payeeIdByName.set(key, id);
      payees.push({ id, name: payeeName });
    }
    return id;
  };
  const payeeName = (ynabId: string | null | undefined) =>
    ynabId ? text(payeeById.get(ynabId)?.name) : null;

  // --- Transactions ------------------------------------------------------------------------
  const kept = src.transactions
    .filter((t) => !t.deleted && accountOf.has(t.account_id))
    .map((t, order) => ({ t, order }))
    .sort((a, b) => (a.t.date < b.t.date ? -1 : a.t.date > b.t.date ? 1 : a.order - b.order))
    .map(({ t }) => t);
  const txById = new Map(kept.map((t) => [t.id, t]));
  const idOf = new Map<string, string>(kept.map((t) => [t.id, newId()]));
  const subsByTx = new Map<string, YnabSubtransaction[]>();
  const subIds = new Set<string>();
  for (const s of src.subtransactions) {
    subIds.add(s.id);
    if (s.deleted) continue;
    const list = subsByTx.get(s.transaction_id) ?? [];
    list.push(s);
    subsByTx.set(s.transaction_id, list);
  }
  const accountName = (id: string) => accountOf.get(id)?.name ?? "?";
  const describe = (t: {
    date: string;
    account_id: string;
    payee_id?: string | null | undefined;
  }) => [t.date, accountName(t.account_id), payeeName(t.payee_id)].filter(Boolean).join(" · ");

  /** The counterpart of a transfer half, if both halves are a consistent pair. */
  const counterpartOf = (t: YnabTransaction): YnabTransaction | null => {
    if (!t.transfer_transaction_id) return null;
    const other = txById.get(t.transfer_transaction_id);
    if (
      !other ||
      other.transfer_transaction_id !== t.id ||
      other.account_id === t.account_id ||
      other.amount !== -t.amount
    ) {
      return null;
    }
    return other;
  };

  // The first transaction of an account may be its "Starting Balance".
  const firstOfAccount = new Map<string, string>();
  for (const t of kept)
    if (!firstOfAccount.has(t.account_id)) firstOfAccount.set(t.account_id, t.id);

  const transactions: PlanTransaction[] = [];
  let transfers = 0;
  let splitTransactions = 0;
  let splitLines = 0;
  for (const t of kept) {
    const id = idOf.get(t.id) as string;
    const account = accountOf.get(t.account_id) as NonNullable<ReturnType<typeof accountOf.get>>;
    const subject = describe(t);
    const amount = money(t.amount, subject);
    const cleared = t.cleared;
    if (cleared !== "uncleared" && cleared !== "cleared" && cleared !== "reconciled") {
      throw new YnabMappingError(
        "invalid_cleared",
        `${subject}: unknown cleared state "${cleared}"`,
      );
    }
    const date = assertDate(t.date, subject);

    const other = counterpartOf(t);
    if (t.transfer_account_id || t.transfer_transaction_id) {
      if (!other) {
        const toSplitLine =
          t.transfer_transaction_id !== null &&
          t.transfer_transaction_id !== undefined &&
          subIds.has(t.transfer_transaction_id);
        items.add(
          toSplitLine ? "transfer_split_counterpart" : "transfer_unlinked",
          subject,
          t.transfer_account_id ? accountName(t.transfer_account_id) : undefined,
        );
      }
    }

    let categoryId = mapCategory(t.category_id, subject);
    const subs = subsByTx.get(t.id) ?? [];
    let splits: PlanSplitLine[] = [];
    if (subs.length > 0) {
      if (!account.onBudget) {
        items.add("split_in_tracking_account", subject);
      } else {
        const lines = subs.map((s, i) => {
          const lineSubject = `${subject} (${i + 1}/${subs.length})`;
          const lineAmount = money(s.amount, lineSubject);
          let lineCategory = mapCategory(s.category_id, lineSubject);
          let memo = text(s.memo);
          if (s.transfer_account_id) {
            // A line that moves money to another account has no counterpart here.
            items.add("split_transfer_line", lineSubject, accountName(s.transfer_account_id));
            lineCategory = null;
            const note = `Transfer → ${accountName(s.transfer_account_id)}`;
            memo = memo ? `${note} (${memo})` : note;
          }
          const ownPayee = payeeOf(s.payee_id);
          return {
            amount: lineAmount,
            categoryId: lineCategory,
            memo,
            payeeId: ownPayee !== null && ownPayee !== payeeOf(t.payee_id) ? ownPayee : null,
            sortOrder: i,
          };
        });
        const problem = validateSplit(amount, lines);
        if (problem === "sum_mismatch") {
          throw new YnabMappingError("split_mismatch", `${subject}: the split lines do not add up`);
        }
        if (problem === "too_few_lines") {
          // A "split" of one line is just a categorized transaction.
          items.add("split_single_line", subject);
          const [line] = lines;
          if (!line || line.amount !== amount) {
            throw new YnabMappingError("split_mismatch", `${subject}: the split line differs`);
          }
          categoryId = line.categoryId;
        } else {
          splits = lines;
          categoryId = null;
          splitTransactions++;
          splitLines += lines.length;
        }
      }
    }

    // Categories only where the account and the transfer allow one (ADR 0012).
    if (splits.length === 0 && categoryId !== null) {
      const allowed = other
        ? transferCategoryAllowed(
            account.onBudget,
            (accountOf.get(other.account_id) as typeof account).onBudget,
          )
        : account.onBudget;
      if (!allowed) {
        items.add("category_dropped", subject);
        categoryId = null;
      }
    }

    const startingBalance =
      !other &&
      splits.length === 0 &&
      payeeName(t.payee_id)?.toLowerCase() === STARTING_BALANCE &&
      firstOfAccount.get(t.account_id) === t.id;
    const payeeId = other || startingBalance ? null : payeeOf(t.payee_id);
    if (other) transfers += 0.5;

    transactions.push({
      id,
      accountId: account.id,
      date,
      amount,
      payeeId,
      categoryId,
      memo: text(t.memo),
      cleared,
      approved: t.approved,
      startingBalance,
      transferTransactionId: other ? (idOf.get(other.id) as string) : null,
      splits,
    });
  }

  // --- Balance check (pure part): our balances must be YNAB's ------------------------------
  const sums = new Map<string, number>();
  for (const t of transactions) sums.set(t.accountId, (sums.get(t.accountId) ?? 0) + t.amount);
  const accountBalances = [...accountOf.values()].map((a) => ({
    accountId: a.id,
    name: a.name,
    balance: money(a.ynab.balance, `balance of ${a.name}`),
  }));
  const wrong = accountBalances.filter((a) => (sums.get(a.accountId) ?? 0) !== a.balance);
  if (wrong.length > 0) {
    throw new YnabMappingError(
      "balance_mismatch",
      `Balances differ from YNAB: ${wrong.map((a) => a.name).join(", ")}`,
    );
  }

  // --- Assignments and the month to compare ------------------------------------------------
  const assignmentSums = new Map<string, number>();
  for (const m of src.months) {
    if (m.deleted) continue;
    const month = assertDate(m.month, "month");
    for (const c of m.categories) {
      if (c.budgeted === 0) continue;
      const ours = categoryOf.get(c.id);
      const where = `${month.slice(0, 7)} · ${c.name}`;
      if (ours === incomeCategoryId) continue;
      if (!ours) {
        // A deleted or unknown category: its assignments can't be kept.
        items.add("assignment_removed_category", where);
        continue;
      }
      const key = `${ours}|${month}`;
      assignmentSums.set(key, (assignmentSums.get(key) ?? 0) + money(c.budgeted, where));
    }
  }
  const assignments: PlanAssignment[] = [];
  for (const [key, assigned] of assignmentSums) {
    const [categoryId = "", month = ""] = key.split("|");
    if (assigned !== 0) assignments.push({ categoryId, month, assigned });
  }

  const currentMonth = options.today.slice(0, 7);
  const compareMonth =
    src.months
      .filter((m) => !m.deleted && m.month.slice(0, 7) <= currentMonth)
      .sort((a, b) => (a.month < b.month ? 1 : -1))[0] ?? null;
  const available = compareMonth
    ? compareMonth.categories.flatMap((c) => {
        const ours = categoryOf.get(c.id);
        const info = ours ? categoryInfo.get(ours) : undefined;
        if (c.deleted || !ours || !info) return [];
        return [
          {
            categoryId: ours,
            name: info.name,
            groupName: info.groupName,
            available: money(c.balance, `available of ${info.name}`),
          },
        ];
      })
    : [];

  // --- Debt categories (ADR 0020) ----------------------------------------------------------
  // YNAB doesn't say which category belongs to which loan. A category with a debt goal is linked
  // to a tracking account when the data already obeys the rules of the link: all its transactions
  // are transfers to that one account (without any, an account of the same name), no split line
  // uses it, and every transfer from an on-budget account to the account is in the category.
  // Otherwise nothing is changed, and the report says why.
  const planTransaction = new Map(transactions.map((t) => [t.id, t]));
  const otherAccountOf = (t: PlanTransaction) =>
    t.transferTransactionId
      ? (planTransaction.get(t.transferTransactionId)?.accountId ?? null)
      : null;
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const debtLinked = new Map<string, string>(); // account id -> category id
  for (const category of categories) {
    const info = categoryInfo.get(category.id);
    if (info?.ynab.goal_type !== "DEBT" || category.paymentAccountId) continue;
    const subject = `${info.groupName} · ${info.name}`;
    const used = transactions.filter((t) => t.categoryId === category.id);
    let reason: string | null = null;
    let candidate: PlanAccount | undefined;
    if (transactions.some((t) => t.splits.some((l) => l.categoryId === category.id))) {
      reason = "split lines use the category";
    } else if (used.length > 0) {
      const others = new Set(used.map(otherAccountOf));
      const [only] = others;
      if (others.size !== 1 || !only) {
        reason = "its transactions are not all transfers to one account";
      } else candidate = accountById.get(only);
    } else {
      const named = accounts.filter(
        (a) => !a.onBudget && a.name.toLowerCase() === category.name.toLowerCase(),
      );
      if (named.length === 1) candidate = named[0];
      else reason = "no transaction and no account of the same name";
    }
    if (candidate && !reason) {
      const account = candidate;
      if (account.onBudget) reason = "the account is on budget";
      else if (debtLinked.has(account.id)) reason = "the account has a debt category already";
      else if (
        transactions.some(
          (t) =>
            accountById.get(t.accountId)?.onBudget &&
            otherAccountOf(t) === account.id &&
            t.categoryId !== category.id,
        )
      ) {
        reason = "transfers to the account are in other categories";
      } else {
        category.debtAccountId = account.id;
        debtLinked.set(account.id, category.id);
      }
    }
    if (reason) items.add("debt_link_skipped", subject, reason);
  }
  const debtOf = (categoryId: string | null) =>
    categories.find((c) => c.id === categoryId)?.debtAccountId ?? null;

  // --- Targets -----------------------------------------------------------------------------
  const targets: PlanTarget[] = [];
  for (const [categoryId, info] of categoryInfo) {
    const c = info.ynab;
    if (!c.goal_type) continue;
    const goalAmount =
      c.goal_target === null || c.goal_target === undefined
        ? null
        : money(c.goal_target, `goal of ${c.name}`);
    const result = mapGoal(c, goalAmount, options.today);
    if (result.ok) targets.push({ categoryId, ...result.target });
    else items.add(result.code, `${info.groupName} · ${c.name}`, result.detail);
  }

  // --- Scheduled transactions --------------------------------------------------------------
  const scheduledSubs = new Map<string, number>();
  for (const s of src.scheduled_subtransactions) {
    if (!s.deleted)
      scheduledSubs.set(
        s.scheduled_transaction_id,
        (scheduledSubs.get(s.scheduled_transaction_id) ?? 0) + 1,
      );
  }
  const schedules: PlanSchedule[] = [];
  for (const s of src.scheduled_transactions) {
    if (s.deleted) continue;
    const nested = s.subtransactions?.filter((x) => !x.deleted).length ?? 0;
    const subject = [s.date_next, accountName(s.account_id), payeeName(s.payee_id)]
      .filter(Boolean)
      .join(" · ");
    const account = accountOf.get(s.account_id);
    if (!account) {
      items.add("scheduled_account_missing", subject);
      continue;
    }
    if ((scheduledSubs.get(s.id) ?? 0) > 0 || nested > 0) {
      items.add("scheduled_split", subject);
      continue;
    }
    if (s.frequency === "twiceAMonth") {
      items.add("scheduled_twice_a_month", subject);
      continue;
    }
    const frequency = FREQUENCIES[s.frequency];
    if (!frequency) {
      items.add("scheduled_frequency_unknown", subject, s.frequency);
      continue;
    }
    schedules.push(mapSchedule(s, frequency));
  }

  function mapSchedule(
    s: YnabScheduledTransaction,
    frequency: { unit: PlanSchedule["frequencyUnit"]; interval: number },
  ): PlanSchedule {
    const account = accountOf.get(s.account_id) as NonNullable<ReturnType<typeof accountOf.get>>;
    const subject = [s.date_next, account.name, payeeName(s.payee_id)].filter(Boolean).join(" · ");
    const nextDate = assertDate(s.date_next, subject);
    const first = assertDate(s.date_first, subject);
    // Monthly and yearly series are computed from the anchor (ADR 0013): the first date, if the
    // next date is on its series (it keeps "the 31st" after short months), else the next date.
    let anchorDate = nextDate;
    if (frequency.unit !== "once" && first <= nextDate) {
      const series = occurrencesThrough(
        {
          anchorDate: first,
          nextDate: first,
          unit: frequency.unit,
          interval: frequency.interval,
          endDate: null,
        },
        nextDate,
      );
      if (series.includes(nextDate)) anchorDate = first;
    }
    let transfer = s.transfer_account_id ? accountOf.get(s.transfer_account_id) : undefined;
    if (s.transfer_account_id && (!transfer || transfer.id === account.id)) {
      items.add("scheduled_transfer_unlinked", subject, accountName(s.transfer_account_id));
      transfer = undefined;
    }
    let categoryId = mapCategory(s.category_id, subject);
    // A debt category belongs to the transfer to its account, and the other way round (ADR 0020).
    if (categoryId !== null && debtOf(categoryId) !== null && debtOf(categoryId) !== transfer?.id) {
      items.add("category_dropped", subject);
      categoryId = null;
    }
    if (transfer && account.onBudget && !transfer.onBudget && debtLinked.has(transfer.id)) {
      categoryId = debtLinked.get(transfer.id) ?? categoryId;
    }
    if (categoryId !== null) {
      const allowed = transfer
        ? transferCategoryAllowed(account.onBudget, transfer.onBudget)
        : account.onBudget;
      if (!allowed) {
        items.add("category_dropped", subject);
        categoryId = null;
      }
    }
    if (nextDate <= options.today) items.add("scheduled_due", subject);
    return {
      accountId: account.id,
      transferAccountId: transfer?.id ?? null,
      nextDate,
      anchorDate,
      frequencyUnit: frequency.unit,
      frequencyInterval: frequency.interval,
      amount: money(s.amount, subject),
      payeeId: transfer ? null : payeeOf(s.payee_id),
      categoryId,
      memo: text(s.memo),
    };
  }

  const counts: ImportCounts = {
    accounts: accounts.length,
    closedAccounts: accounts.filter((a) => a.closed).length,
    categoryGroups: groups.length,
    categories: categories.length,
    paymentCategories: categories.filter((c) => c.paymentAccountId).length,
    debtCategories: debtLinked.size,
    payees: payees.length,
    assignments: assignments.length,
    transactions: transactions.length,
    transfers,
    splitTransactions,
    splitLines,
    scheduledTransactions: schedules.length,
    targets: targets.length,
  };

  return {
    budget: { name, currency, incomeCategoryId },
    accounts,
    groups,
    categories,
    payees,
    assignments,
    transactions,
    schedules,
    targets,
    expected: {
      accountBalances,
      month: compareMonth ? compareMonth.month.slice(0, 7) : null,
      available,
      readyToAssign:
        compareMonth?.to_be_budgeted === null || compareMonth?.to_be_budgeted === undefined
          ? null
          : money(compareMonth.to_be_budgeted, "Ready to Assign"),
    },
    counts,
    items: items.list,
    idOf,
  };
}
