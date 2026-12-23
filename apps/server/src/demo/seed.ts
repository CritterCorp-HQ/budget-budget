/**
 * Loads the demo data set (dataset.ts) into an empty instance. Everything goes through the API,
 * so the data obeys the same rules as data a person enters (transfers, splits, debt and payment
 * categories, targets). Only what the API cannot do is written directly: marking the last days
 * as imported and not yet reviewed, as a bank sync would.
 */
import { and, eq, inArray } from "drizzle-orm";
import { readableMemo } from "../bank/mapping.ts";
import type { Database } from "../db/client.ts";
import { accounts, transactions } from "../db/schema.ts";
import type { Transaction } from "../integrations/enable-banking/types.ts";
import type { DemoBudget, DemoDataset, DemoTransaction } from "./dataset.ts";
import { addDays } from "./dataset.ts";

/** What the seed needs from a client: requests to `/api/…` with a session. */
export interface ApiClient {
  request(method: string, path: string, body?: unknown): Promise<Response>;
}

interface FetchApp {
  request(
    input: string,
    init: RequestInit,
    env: { incoming: { socket: { remoteAddress: string } } },
  ): Response | Promise<Response>;
}

/** A browser-like client with a cookie jar that talks to the app in-process (no HTTP server). */
export class InProcessClient implements ApiClient {
  readonly #app: FetchApp;
  readonly #origin: string;
  readonly #cookies = new Map<string, string>();

  constructor(app: FetchApp, appUrl: string) {
    this.#app = app;
    this.#origin = new URL(appUrl).origin;
  }

  async request(method: string, path: string, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = { origin: this.#origin };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (this.#cookies.size > 0) {
      headers.cookie = [...this.#cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    const res = await this.#app.request(
      `/api${path}`,
      { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) },
      { incoming: { socket: { remoteAddress: "127.0.0.1" } } },
    );
    for (const line of res.headers.getSetCookie()) {
      const [pair = ""] = line.split(";");
      const eq = pair.indexOf("=");
      const value = pair.slice(eq + 1);
      if (value === "") this.#cookies.delete(pair.slice(0, eq));
      else this.#cookies.set(pair.slice(0, eq), value);
    }
    return res;
  }
}

async function call<T = Record<string, unknown>>(
  client: ApiClient,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const res = await client.request(method, path, body);
  if (!res.ok) {
    throw new Error(
      `demo seed: ${method} ${path} → ${res.status} ${await res.text()}\n${JSON.stringify(body)}`,
    );
  }
  return (await res.json()) as T;
}

interface CategoryList {
  income: { id: string };
  groups: { id: string; name: string; categories: { id: string; name: string }[] }[];
}

export interface SeedSummary {
  workspaces: number;
  transactions: number;
  toReview: number;
}

export async function seedDemo({
  setupToken,
  db,
  client,
  dataset,
  today,
  log = () => {},
}: {
  setupToken: string;
  db: Database;
  /** A fresh, logged-out client per call (owner, partner). */
  client: () => ApiClient;
  dataset: DemoDataset;
  today: string;
  log?: (message: string) => void;
}): Promise<SeedSummary> {
  const owner = client();
  await call(owner, "POST", "/auth/sign-up/email", { ...dataset.owner, setupToken });

  const household = await seedBudget(db, owner, dataset.household, today, log);
  const club = await seedBudget(db, owner, dataset.club, today, log);

  const invite = await call<{ url: string }>(
    owner,
    "POST",
    `/workspaces/${household.id}/invitations`,
    { role: "editor" },
  );
  await call(client(), "POST", `/invitations/${invite.url.split("/").pop()}/sign-up`, {
    ...dataset.partner,
  });
  await call(owner, "POST", `/workspaces/${household.id}/invitations`, dataset.invitation);

  return {
    workspaces: 2,
    transactions: household.transactions + club.transactions,
    toReview: household.toReview + club.toReview,
  };
}

async function seedBudget(
  db: Database,
  api: ApiClient,
  budget: DemoBudget,
  today: string,
  log: (message: string) => void,
) {
  log(`${budget.name}: accounts and categories`);
  const { id } = await call<{ id: string }>(api, "POST", "/workspaces", { name: budget.name });
  const base = `/workspaces/${id}`;

  const accountIds: Record<string, string> = {};
  for (const account of budget.accounts) {
    const created = await call<{ id: string }>(api, "POST", `${base}/accounts`, {
      name: account.name,
      type: account.type,
      ...(account.startingBalance !== 0 && {
        startingBalance: { amount: account.startingBalance, date: budget.start },
      }),
    });
    accountIds[account.key] = created.id;
    if (account.paymentCategory) {
      await call(api, "PATCH", `${base}/accounts/${created.id}`, { paymentCategory: true });
    }
  }
  const accountId = (key: string) => {
    const found = accountIds[key];
    if (!found) throw new Error(`demo seed: unknown account "${key}"`);
    return found;
  };

  const categoryIds: Record<string, string> = {};
  for (const group of budget.groups) {
    let list = await call<CategoryList>(api, "POST", `${base}/category-groups`, {
      name: group.name,
    });
    const groupId = list.groups.find((g) => g.name === group.name)?.id;
    if (!groupId) throw new Error(`demo seed: group "${group.name}" missing`);
    for (const category of group.categories) {
      list = await call<CategoryList>(api, "POST", `${base}/categories`, {
        groupId,
        name: category.name,
      });
      const created = list.groups
        .find((g) => g.id === groupId)
        ?.categories.find((c) => c.name === category.name);
      if (!created) throw new Error(`demo seed: category "${category.name}" missing`);
      categoryIds[category.key] = created.id;
      categoryIds.income = list.income.id;
      await call(api, "PATCH", `${base}/categories/${created.id}`, { icon: category.icon });
      if (category.debtAccount) {
        await call(api, "PUT", `${base}/categories/${created.id}/debt-account`, {
          accountId: accountId(category.debtAccount),
        });
      }
      if (category.target) {
        await call(api, "PUT", `${base}/categories/${created.id}/target`, category.target);
      }
    }
  }
  const categoryId = (key: string | undefined) => {
    if (key === undefined) return undefined;
    const found = categoryIds[key];
    if (!found) throw new Error(`demo seed: unknown category "${key}"`);
    return found;
  };

  const tagIds: Record<string, string> = {};
  for (const tag of budget.tags) {
    const created = await call<{ id: string }>(api, "POST", `${base}/tags`, {
      name: tag.name,
      color: tag.color,
    });
    tagIds[tag.key] = created.id;
  }

  for (const rule of budget.rules) {
    await call(api, "POST", `${base}/rules`, {
      field: rule.field,
      operator: rule.operator,
      value: rule.value,
      ...(rule.setPayeeName && { setPayeeName: rule.setPayeeName }),
      ...(rule.setCategory && { setCategoryId: categoryId(rule.setCategory) }),
    });
  }

  // Transactions, oldest first. Hand-entered ones older than a few days are cleared.
  const sorted = budget.transactions
    .map((t, index) => ({ t, index }))
    .sort((a, b) => a.t.date.localeCompare(b.t.date) || a.index - b.index)
    .map(({ t }) => t);
  const clearedUntil = addDays(today, -3);
  const imported: { id: string; t: DemoTransaction }[] = [];
  for (const [n, t] of sorted.entries()) {
    if (n > 0 && n % 500 === 0) log(`${budget.name}: ${n} of ${sorted.length} transactions`);
    const created = await call<{ id: string }>(api, "POST", `${base}/transactions`, {
      accountId: accountId(t.account),
      date: t.date,
      amount: t.amount,
      ...(t.payee && { payeeName: t.payee }),
      ...(t.transfer && { transferAccountId: accountId(t.transfer) }),
      ...(t.category && { categoryId: categoryId(t.category) }),
      ...(t.splits && {
        splits: t.splits.map((line) => ({
          amount: line.amount,
          categoryId: categoryId(line.category),
          ...(line.memo && { memo: line.memo }),
        })),
      }),
      ...(t.memo && { memo: t.memo }),
      cleared: !t.imported && t.date <= clearedUntil,
    });
    if (t.tags?.length) {
      await call(api, "PUT", `${base}/transactions/${created.id}/tags`, {
        tagIds: t.tags.map((key) => {
          const tag = tagIds[key];
          if (!tag) throw new Error(`demo seed: unknown tag "${key}"`);
          return tag;
        }),
      });
    }
    if (t.imported) imported.push({ id: created.id, t });
  }

  log(`${budget.name}: assigning`);
  const topUpTotals: Record<string, number> = {};
  const months = Object.keys(budget.assignments).sort();
  const planned = (month: string | undefined) =>
    month === undefined
      ? 0
      : Object.values(budget.assignments[month] ?? {}).reduce((sum, n) => sum + n, 0) +
        (budget.keep[month] ?? 0);
  for (const [i, month] of months.entries()) {
    for (const [key, assigned] of Object.entries(budget.assignments[month] ?? {})) {
      if (assigned === 0) continue;
      await call(api, "PUT", `${base}/months/${month}/categories/${categoryId(key)}`, { assigned });
    }
    // Salaries arrive at the end of a month and pay for the next one: keep that much.
    const next = months[i + 1];
    const reserve = next === undefined ? (budget.keep[month] ?? 0) : planned(next);
    const summary = await call<{
      readyToAssign: number;
      categories: Record<string, { assigned: number; available: number }>;
    }>(api, "GET", `${base}/months/${month}`);
    let rest = summary.readyToAssign - reserve;
    // Past months: cover what was overspent, as one does at the end of a month. The current
    // month keeps its overspending, so the budget screen has something to show.
    if (next !== undefined) {
      for (const [category, { assigned, available }] of Object.entries(summary.categories)) {
        if (available >= 0) continue;
        await call(api, "PUT", `${base}/months/${month}/categories/${category}`, {
          assigned: assigned - available,
        });
        rest += available;
      }
    }
    for (const { category, limit } of budget.topUp) {
      const amount = Math.min(rest, limit - (topUpTotals[category] ?? 0));
      if (amount <= 0) continue;
      await call(api, "PUT", `${base}/months/${month}/categories/${categoryId(category)}`, {
        assigned: amount,
      });
      topUpTotals[category] = (topUpTotals[category] ?? 0) + amount;
      rest -= amount;
    }
  }

  for (const s of budget.schedules) {
    await call(api, "POST", `${base}/scheduled-transactions`, {
      accountId: accountId(s.account),
      date: s.date,
      frequency: s.frequency,
      amount: s.amount,
      ...(s.payee && { payeeName: s.payee }),
      ...(s.transfer && { transferAccountId: accountId(s.transfer) }),
      ...(s.category && { categoryId: categoryId(s.category) }),
      ...(s.memo && { memo: s.memo }),
    });
  }

  for (const account of budget.accounts.filter((a) => a.loan)) {
    await call(api, "PUT", `${base}/accounts/${accountId(account.key)}/loan`, {
      interestRate: account.loan?.interestRate,
      ratePeriod: "year",
      bookingFrequency: "monthly",
      bookingDay: 1,
      paymentMode: "schedules",
      paymentDay: 1,
    });
  }

  for (const account of budget.accounts.filter((a) => a.investment)) {
    await call(api, "PUT", `${base}/accounts/${accountId(account.key)}/investment`, {
      expectedReturn: account.investment?.expectedReturn,
      bookingFrequency: "monthly",
      bookingDay: 1,
      // The monthly savings plan of the history above.
      savingsMode: "fixed",
      savingsAmount: 30_000,
      savingsDay: 2,
      savingsGrowth: 3_000_000,
      // Set for the demo, so the range shows even with a short history.
      expectedVolatility: 14_000_000,
      targetKind: "amount",
      targetAmount: account.investment?.targetAmount,
    });
    await call(
      api,
      "PUT",
      `${base}/accounts/${accountId(account.key)}/investment/withdrawal-plan`,
      {
        mode: "duration",
        years: 25,
        startDate: null,
        returnRate: 3_000_000,
        indexed: true,
        taxKind: "equity",
        churchTax: 0,
        allowance: 100_000,
        baseRate: 3_200_000,
      },
    );
  }

  // Reconcile up to now, then the imports arrive (booked, so cleared, but not yet reviewed).
  const { accounts: listed } = await call<{
    accounts: { id: string; clearedBalance: number }[];
  }>(api, "GET", `${base}/accounts`);
  for (const key of budget.reconcile) {
    const account = listed.find((a) => a.id === accountId(key));
    if (!account) continue;
    await call(api, "POST", `${base}/accounts/${account.id}/reconcile`, {
      balance: account.clearedBalance,
    });
  }
  await markImported(db, id, imported);

  for (const account of budget.accounts.filter((a) => a.closed)) {
    await call(api, "POST", `${base}/accounts/${accountId(account.key)}/close`);
  }

  return { id, transactions: sorted.length, toReview: imported.length };
}

/** What a bank sync would have stored for these transactions (Enable Banking's format). */
async function markImported(
  db: Database,
  workspaceId: string,
  imported: { id: string; t: DemoTransaction }[],
) {
  if (imported.length === 0) return;
  const owned = await db
    .select({ id: transactions.id })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(
      and(
        eq(accounts.workspaceId, workspaceId),
        inArray(
          transactions.id,
          imported.map((i) => i.id),
        ),
      ),
    );
  if (owned.length !== imported.length) throw new Error("demo seed: imported rows missing");
  await db.transaction(async (tx) => {
    for (const [n, { id, t }] of imported.entries()) {
      if (!t.imported) continue;
      const outflow = t.amount < 0;
      const party = { name: t.payee ?? null };
      const raw: Transaction = {
        entry_reference: `DEMO-${t.date.replaceAll("-", "")}-${n + 1}`,
        transaction_amount: { currency: "EUR", amount: (Math.abs(t.amount) / 100).toFixed(2) },
        credit_debit_indicator: outflow ? "DBIT" : "CRDT",
        status: "BOOK",
        booking_date: t.date,
        value_date: t.date,
        ...(outflow
          ? { creditor: party, creditor_account: { iban: t.imported.iban } }
          : { debtor: party, debtor_account: { iban: t.imported.iban } }),
        remittance_information: [t.imported.remittance],
      };
      await tx
        .update(transactions)
        .set({
          importId: raw.entry_reference,
          importData: raw,
          memo: readableMemo(raw),
          cleared: "cleared",
          approved: false,
        })
        .where(eq(transactions.id, id));
    }
  });
}
