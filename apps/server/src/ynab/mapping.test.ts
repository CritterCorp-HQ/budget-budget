import { describe, expect, it } from "vitest";
import { TODAY, ynabFixture } from "./fixture.ts";
import { mapGoal } from "./goals.ts";
import { type ImportPlan, mapYnabBudget, milliToMinor, YnabMappingError } from "./mapping.ts";

function map(mutate?: (b: ReturnType<typeof ynabFixture>) => void, options = {}) {
  const budget = ynabFixture();
  mutate?.(budget);
  let n = 0;
  return mapYnabBudget(budget, { today: TODAY, newId: () => `id-${++n}`, ...options });
}

const account = (plan: ImportPlan, name: string) => {
  const found = plan.accounts.find((a) => a.name === name);
  if (!found) throw new Error(`no account ${name}`);
  return found;
};
const category = (plan: ImportPlan, name: string) => {
  const found = plan.categories.find((c) => c.name === name);
  if (!found) throw new Error(`no category ${name}`);
  return found;
};
const tx = (plan: ImportPlan, ynabId: string) => {
  const id = plan.idOf.get(ynabId);
  const found = plan.transactions.find((t) => t.id === id);
  if (!found) throw new Error(`no transaction ${ynabId}`);
  return found;
};
const items = (plan: ImportPlan, code: string) => plan.items.filter((i) => i.code === code);

describe("budget and accounts", () => {
  const plan = map();

  it("is named after the YNAB budget (or the given name) and takes its currency", () => {
    expect(plan.budget).toMatchObject({ name: "Haushalt (YNAB)", currency: "EUR" });
    expect(map(undefined, { name: " Mein Budget " }).budget.name).toBe("Mein Budget");
    expect(map((b) => (b.currency_format = null), { currency: "chf" }).budget.currency).toBe("CHF");
  });

  it("fails without a known currency", () => {
    expect(() => map((b) => (b.currency_format = null))).toThrow(/currency/);
  });

  it("maps accounts in order, skipping deleted ones", () => {
    expect(plan.accounts.map((a) => [a.name, a.type, a.onBudget, a.closed, a.sortOrder])).toEqual([
      ["Girokonto", "checking", true, false, 0],
      ["Tagesgeld", "savings", true, false, 1],
      ["Bargeld", "cash", true, false, 2],
      ["Visa", "credit_card", true, false, 3],
      ["Altes Konto", "checking", true, true, 4],
      ["Autokredit", "loan", false, false, 5],
      ["Depot", "other", false, false, 6],
    ]);
    expect(plan.counts).toMatchObject({ accounts: 7, closedAccounts: 1 });
  });

  it("maps every YNAB account type and reports unknown ones as other", () => {
    const types: Record<string, string> = {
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
    for (const [ynab, ours] of Object.entries(types)) {
      const p = map((b) => {
        const a = b.accounts[0];
        if (a) a.type = ynab;
        b.transactions = b.transactions.filter((t) => t.account_id !== a?.id);
        if (a) a.balance = 0;
        b.subtransactions = [];
      });
      expect(p.accounts[0]?.type, ynab).toBe(ours);
    }
    const unknown = map((b) => {
      const a = b.accounts[1];
      if (a) a.type = "crypto";
    });
    expect(unknown.accounts[1]?.type).toBe("other");
    expect(items(unknown, "account_type_unknown")).toHaveLength(1);
  });
});

describe("categories", () => {
  const plan = map();

  it("imports groups and categories in order, without YNAB's internal ones", () => {
    expect(plan.groups.map((g) => [g.name, g.hidden, g.sortOrder])).toEqual([
      ["Fixkosten", false, 0],
      ["Alltag", false, 1],
      ["Kreditkartenzahlungen", false, 2],
      ["Altlasten", true, 3],
    ]);
    expect(plan.categories.map((c) => c.name)).toEqual([
      "Miete",
      "Strom",
      "Kredit",
      "Lebensmittel",
      "Tanken",
      "Abos",
      "Urlaub",
      "Visa",
      "Altlast",
    ]);
    expect(category(plan, "Abos").hidden).toBe(true);
    expect(category(plan, "Strom").sortOrder).toBe(1);
    expect(category(plan, "Lebensmittel").sortOrder).toBe(0);
  });

  it("enables the payment category of the card account", () => {
    expect(category(plan, "Visa").paymentAccountId).toBe(account(plan, "Visa").id);
    expect(plan.counts.paymentCategories).toBe(1);
    expect(plan.categories.filter((c) => c.paymentAccountId)).toHaveLength(1);
  });

  it("recognizes YNAB's internal group by its name when the flags are missing", () => {
    const p = map((b) => {
      for (const g of b.category_groups) if (g.id === "g-internal") g.internal = null;
      for (const c of b.categories) if (c.category_group_id === "g-internal") c.internal = null;
    });
    expect(p.groups.map((g) => g.name)).not.toContain("Internal Master Category");
    expect(p.categories.map((c) => c.name)).not.toContain("Uncategorized");
    expect(tx(p, "t-start").categoryId).toBe(p.budget.incomeCategoryId);
  });

  it("reports a category whose group is gone", () => {
    expect(items(plan, "category_without_group").map((i) => i.subject)).toEqual(["Ohne Gruppe"]);
  });

  it("moves an emoji at the start of a category name into the icon", () => {
    const p = map((b) => {
      for (const c of b.categories) {
        if (c.name === "Strom") c.name = "💡 Strom";
        if (c.name === "Miete") c.name = "🏠Miete";
        if (c.name === "Tanken") c.name = "Tanken ⛽";
      }
    });
    expect(category(p, "Strom").icon).toBe("💡");
    expect(category(p, "Miete").icon).toBe("🏠");
    expect(category(p, "Tanken ⛽").icon).toBeNull();
    expect(category(p, "Lebensmittel").icon).toBeNull();
  });

  it("keeps a category named like a card in an ordinary group a regular one", () => {
    const p = map((b) => {
      const cat = b.categories.find((c) => c.name === "Strom");
      if (cat) cat.name = "Visa";
    });
    expect(p.categories.filter((c) => c.paymentAccountId)).toHaveLength(1);
    expect(p.categories.find((c) => c.name === "Visa" && !c.paymentAccountId)).toBeDefined();
  });
});

describe("payees", () => {
  const plan = map();

  it("creates the used payees only, once per name ignoring case", () => {
    expect(plan.payees.map((p) => p.name).sort()).toEqual([
      "Arbeitgeber",
      "Rewe",
      "Tankstelle",
      "Vermieter",
    ]);
  });
});

describe("transactions", () => {
  const plan = map();

  it("skips deleted transactions and those of deleted accounts", () => {
    expect(plan.transactions).toHaveLength(plan.counts.transactions);
    expect(plan.transactions.some((t) => t.amount === -999_00)).toBe(false);
    expect(plan.transactions.some((t) => t.amount === -12_00)).toBe(false);
    expect(plan.counts.transactions).toBe(27);
  });

  it("converts milliunits to cents and keeps date, memo, cleared and approved", () => {
    const rent = plan.transactions.find((t) => t.memo === "Miete September");
    expect(rent).toMatchObject({
      date: "2026-09-06",
      amount: -90000,
      cleared: "reconciled",
      approved: true,
    });
    const fuel = plan.transactions.find((t) => t.date === "2026-11-03");
    expect(fuel).toMatchObject({ cleared: "uncleared", approved: false, amount: -6000 });
    expect(plan.transactions.find((t) => t.memo === "Brötchen")?.payeeId).toBe(
      plan.payees.find((p) => p.name === "Rewe")?.id,
    );
  });

  it("maps the income category and drops transfer payees", () => {
    const salary = plan.transactions.find((t) => t.date === "2026-10-05");
    expect(salary?.categoryId).toBe(plan.budget.incomeCategoryId);
    expect(tx(plan, "t-sav-out").payeeId).toBeNull();
  });

  it("marks the Starting Balance transaction of each account", () => {
    const starts = plan.transactions.filter((t) => t.startingBalance).map((t) => t.amount);
    expect(starts.sort((a, b) => a - b)).toEqual([
      -1_000_000, 5000, 10_000, 100_000, 200_000, 500_000,
    ]);
    const girokonto = tx(plan, "t-start");
    expect(girokonto).toMatchObject({
      startingBalance: true,
      payeeId: null,
      categoryId: plan.budget.incomeCategoryId,
    });
    // Tracking accounts have no categories.
    expect(tx(plan, "t-loan-start")).toMatchObject({ startingBalance: true, categoryId: null });
  });

  it("does not mark a later Starting Balance payee transaction", () => {
    const p = map((b) => {
      const t = b.transactions.find((x) => x.id === "t-cash-start");
      if (t) t.date = "2026-11-10";
    });
    expect(tx(p, "t-cash-start").startingBalance).toBe(false);
  });

  it("links both halves of a transfer", () => {
    for (const [a, b] of [
      ["t-sav-out", "t-sav-in"],
      ["t-loan-out", "t-loan-in"],
      ["t-pay-out", "t-pay-in"],
      ["t-old-out", "t-old-in"],
    ] as const) {
      expect(tx(plan, a).transferTransactionId).toBe(tx(plan, b).id);
      expect(tx(plan, b).transferTransactionId).toBe(tx(plan, a).id);
      expect(tx(plan, a).amount).toBe(-tx(plan, b).amount);
    }
    expect(plan.counts.transfers).toBe(4);
  });

  it("keeps the category on the on-budget half of a transfer to a tracking account only", () => {
    expect(tx(plan, "t-loan-out").categoryId).toBe(category(plan, "Kredit").id);
    expect(tx(plan, "t-loan-in").categoryId).toBeNull();
    expect(tx(plan, "t-pay-out").categoryId).toBeNull();
  });

  it("drops a category a transfer half may not have", () => {
    const p = map((b) => {
      const t = b.transactions.find((x) => x.id === "t-sav-out");
      if (t) t.category_id = "cat-food";
    });
    expect(tx(p, "t-sav-out").categoryId).toBeNull();
    expect(items(p, "category_dropped")).toHaveLength(2); // and the scheduled transfer
  });

  it("imports splits as lines that add up", () => {
    const split = tx(plan, "t-split");
    expect(split).toMatchObject({ amount: -8000, categoryId: null });
    expect(split.splits).toEqual([
      {
        amount: -6000,
        categoryId: category(plan, "Lebensmittel").id,
        memo: "Essen",
        payeeId: null,
        sortOrder: 0,
      },
      {
        amount: -2000,
        categoryId: category(plan, "Strom").id,
        memo: null,
        payeeId: null,
        sortOrder: 1,
      },
    ]);
    expect(plan.counts).toMatchObject({ splitTransactions: 2, splitLines: 4 });
  });

  it("imports a transfer line of a split as an uncategorized, annotated line", () => {
    const split = tx(plan, "t-split-transfer");
    expect(split.splits).toHaveLength(2);
    expect(split.splits.reduce((s, l) => s + l.amount, 0)).toBe(split.amount);
    expect(split.splits[1]).toMatchObject({
      amount: -5000,
      categoryId: null,
      memo: "Transfer → Tagesgeld (Sparen)",
    });
    expect(items(plan, "split_transfer_line")).toHaveLength(1);
    // The other account's side becomes an ordinary transaction.
    expect(tx(plan, "t-split-counterpart")).toMatchObject({
      amount: 5000,
      transferTransactionId: null,
      payeeId: null,
    });
    expect(items(plan, "transfer_split_counterpart")).toHaveLength(1);
  });

  it("rejects a split that doesn't add up", () => {
    expect(() =>
      map((b) => {
        const s = b.subtransactions.find((x) => x.id === "s-2");
        if (s) s.amount = -19_000;
      }),
    ).toThrow(YnabMappingError);
  });

  it("turns a transfer without a consistent counterpart into a plain transaction", () => {
    const p = map((b) => {
      const t = b.transactions.find((x) => x.id === "t-sav-in");
      if (t) t.deleted = true;
      const account = b.accounts.find((a) => a.id === "acc-save");
      if (account) account.balance -= 500_000;
    });
    expect(tx(p, "t-sav-out").transferTransactionId).toBeNull();
    expect(items(p, "transfer_unlinked")).toHaveLength(1);
  });

  it("checks the balances against YNAB's", () => {
    expect(() =>
      map((b) => {
        const a = b.accounts[0];
        if (a) a.balance += 10;
      }),
    ).toThrow(/Balances differ.*Girokonto/);
  });

  it("refuses an amount that doesn't convert exactly", () => {
    expect(() =>
      map((b) => {
        const t = b.transactions.find((x) => x.id === "t-sav-out");
        if (t) t.amount = -500_005;
      }),
    ).toThrow(/exactly/);
  });

  it("refuses an unknown cleared state and a bad date", () => {
    expect(() =>
      map((b) => {
        const t = b.transactions[0];
        if (t) t.cleared = "pending";
      }),
    ).toThrow(/cleared/);
    expect(() =>
      map((b) => {
        const t = b.transactions[0];
        if (t) t.date = "2026-02-30";
      }),
    ).toThrow(/calendar date/);
  });

  it("maps a category that no longer exists to uncategorized", () => {
    const p = map((b) => {
      const t = b.transactions.find((x) => x.memo === "Brötchen");
      if (t) t.category_id = "cat-vanished";
    });
    expect(p.transactions.find((t) => t.memo === "Brötchen")?.categoryId).toBeNull();
    expect(items(p, "category_unknown")).toHaveLength(1);
  });
});

describe("assignments", () => {
  const plan = map();

  it("takes the assigned amount per category and month, not zeros", () => {
    const rent = category(plan, "Miete").id;
    const rows = plan.assignments.filter((a) => a.categoryId === rent);
    expect(rows.map((r) => [r.month, r.assigned])).toEqual([
      ["2026-09-01", 90000],
      ["2026-10-01", 90000],
      ["2026-11-01", 90000],
      ["2026-12-01", 90000],
    ]);
    expect(plan.assignments.filter((a) => a.categoryId === category(plan, "Visa").id)).toEqual([]);
    expect(plan.counts.assignments).toBe(15);
  });

  it("reports assignments to deleted categories", () => {
    expect(items(plan, "assignment_removed_category").map((i) => i.subject)).toEqual([
      "2026-09 · cat-removed",
    ]);
  });

  it("carries YNAB's figures of the current month for the comparison", () => {
    expect(plan.expected.month).toBe("2026-11");
    expect(plan.expected.readyToAssign).toBe(680000);
    const fuel = plan.expected.available.find((a) => a.name === "Tanken");
    expect(fuel).toMatchObject({ available: 19000, groupName: "Alltag" });
  });

  it("uses the latest month up to today and none if YNAB has no data yet", () => {
    expect(map(undefined, { today: "2026-10-31" }).expected.month).toBe("2026-10");
    expect(map(undefined, { today: "2026-08-01" }).expected.month).toBeNull();
  });
});

describe("scheduled transactions", () => {
  const plan = map();
  const byMemoOrAmount = (amount: number, date: string) =>
    plan.schedules.find((s) => s.amount === amount && s.nextDate === date);

  it("maps frequencies", () => {
    expect(byMemoOrAmount(-90000, "2026-12-01")).toMatchObject({
      frequencyUnit: "month",
      frequencyInterval: 1,
      memo: "Miete",
      categoryId: category(plan, "Miete").id,
    });
    expect(byMemoOrAmount(-2000, "2026-11-20")).toMatchObject({
      frequencyUnit: "week",
      frequencyInterval: 4,
    });
    expect(byMemoOrAmount(-24000, "2026-12-31")).toMatchObject({
      frequencyUnit: "year",
      frequencyInterval: 1,
    });
    expect(byMemoOrAmount(-5000, "2026-12-24")).toMatchObject({
      frequencyUnit: "once",
      frequencyInterval: 1,
    });
    expect(byMemoOrAmount(-6000, "2026-03-01")).toMatchObject({
      frequencyUnit: "year",
      frequencyInterval: 2,
    });
    expect(byMemoOrAmount(-4500, "2026-11-10")).toMatchObject({
      frequencyUnit: "month",
      frequencyInterval: 3,
    });
  });

  it("maps the remaining frequencies", () => {
    const expected: Record<string, [string, number]> = {
      daily: ["day", 1],
      weekly: ["week", 1],
      everyOtherWeek: ["week", 2],
      every4Weeks: ["week", 4],
      monthly: ["month", 1],
      everyOtherMonth: ["month", 2],
      every3Months: ["month", 3],
      every4Months: ["month", 4],
      twiceAYear: ["month", 6],
      yearly: ["year", 1],
      everyOtherYear: ["year", 2],
      never: ["once", 1],
    };
    for (const [frequency, [unit, interval]] of Object.entries(expected)) {
      const p = map((b) => {
        const s = b.scheduled_transactions.find((x) => x.id === "sc-gym");
        if (s) {
          s.frequency = frequency;
          s.date_first = s.date_next;
        }
      });
      const found = p.schedules.find((s) => s.amount === -2000);
      expect([found?.frequencyUnit, found?.frequencyInterval], frequency).toEqual([unit, interval]);
    }
  });

  it("anchors a monthly schedule on its first date so it keeps the 31st", () => {
    const phone = plan.schedules.find((s) => s.nextDate === "2026-11-30");
    expect(phone?.anchorDate).toBe("2026-01-31");
  });

  it("anchors on the next date if that is not on the series of the first date", () => {
    const p = map((b) => {
      const s = b.scheduled_transactions.find((x) => x.id === "sc-phone");
      if (s) s.date_first = "2026-01-15";
    });
    expect(p.schedules.find((s) => s.nextDate === "2026-11-30")?.anchorDate).toBe("2026-11-30");
  });

  it("supports transfers; the category stays only towards a tracking account", () => {
    const toSavings = plan.schedules.find((s) => s.nextDate === "2026-12-05");
    expect(toSavings).toMatchObject({
      transferAccountId: account(plan, "Tagesgeld").id,
      payeeId: null,
      categoryId: null,
    });
    const toLoan = plan.schedules.find((s) => s.nextDate === "2026-11-20" && s.amount === -30000);
    expect(toLoan).toMatchObject({
      transferAccountId: account(plan, "Autokredit").id,
      categoryId: category(plan, "Kredit").id,
    });
  });

  it("reports what it can't import", () => {
    expect(items(plan, "scheduled_twice_a_month")).toHaveLength(1);
    expect(items(plan, "scheduled_split")).toHaveLength(1);
    expect(items(plan, "scheduled_frequency_unknown")).toHaveLength(1);
    expect(items(plan, "scheduled_account_missing")).toHaveLength(1);
    expect(plan.counts.scheduledTransactions).toBe(plan.schedules.length);
    // 14 in the export: deleted one, twiceAMonth, split, unknown frequency, deleted account.
    expect(plan.schedules).toHaveLength(9);
  });

  it("tells about schedules that are already due", () => {
    expect(items(plan, "scheduled_due").length).toBe(2);
  });

  it("imports the income category of a schedule", () => {
    const p = map((b) => {
      const s = b.scheduled_transactions.find((x) => x.id === "sc-salary");
      if (s) s.frequency = "monthly";
    });
    expect(p.schedules.find((s) => s.amount === 150000)?.categoryId).toBe(
      p.budget.incomeCategoryId,
    );
  });
});

describe("goals", () => {
  const plan = map();
  const target = (name: string) =>
    plan.targets.find((t) => t.categoryId === category(plan, name).id);

  it("maps the goal types", () => {
    expect(target("Strom")).toMatchObject({ type: "balance", amount: 50000 });
    expect(target("Tanken")).toMatchObject({
      type: "balance_by_date",
      amount: 30000,
      month: "2027-03",
    });
    expect(target("Lebensmittel")).toMatchObject({
      type: "set_aside",
      amount: 25000,
      unit: "months",
      count: 1,
    });
    expect(target("Miete")).toMatchObject({
      type: "set_aside",
      amount: 90000,
      unit: "months",
      count: 1,
      due: "2026-12-01",
    });
    expect(target("Abos")).toMatchObject({
      type: "refill",
      amount: 12000,
      count: 12,
      due: "2027-01-01",
    });
    expect(target("Urlaub")).toMatchObject({ type: "balance_by_date", month: "2027-05" });
  });

  it("maps a debt goal to a monthly set-aside", () => {
    expect(target("Kredit")).toMatchObject({
      type: "set_aside",
      amount: 30000,
      unit: "months",
      count: 1,
    });
  });

  it("reports goals without equivalent", () => {
    expect(items(plan, "goal_unsupported").map((i) => i.subject)).toEqual(["Altlasten · Altlast"]);
    expect(plan.counts.targets).toBe(7);
  });
});

describe("mapGoal", () => {
  const today = TODAY;
  const need = (g: object) => mapGoal({ goal_type: "NEED", ...g }, 10000, today);

  it("maps the NEED cadences", () => {
    const set = (cadence: number, frequency: number | null = 1) =>
      need({
        goal_needs_whole_amount: true,
        goal_cadence: cadence,
        goal_cadence_frequency: frequency,
        goal_target_date: "2027-02-10",
      });
    expect(set(1, 3)).toMatchObject({ ok: true, target: { unit: "months", count: 3 } });
    expect(set(2, 2)).toMatchObject({ ok: true, target: { unit: "weeks", count: 2 } });
    expect(set(3)).toMatchObject({ ok: true, target: { unit: "months", count: 2 } });
    expect(set(4)).toMatchObject({ ok: true, target: { unit: "months", count: 3 } });
    expect(set(12)).toMatchObject({ ok: true, target: { unit: "months", count: 11 } });
    expect(set(13, 3)).toMatchObject({ ok: true, target: { unit: "years", count: 3 } });
    expect(set(14)).toMatchObject({ ok: true, target: { unit: "years", count: 2 } });
    expect(set(99)).toMatchObject({ ok: false, code: "goal_unsupported" });
  });

  it("refills by months, years count 12 months", () => {
    const refill = (cadence: number, frequency = 1) =>
      need({
        goal_needs_whole_amount: false,
        goal_cadence: cadence,
        goal_cadence_frequency: frequency,
        goal_target_date: "2027-02-10",
      });
    expect(refill(1)).toMatchObject({
      ok: true,
      target: { type: "refill", count: 1, due: "2027-02-01" },
    });
    expect(refill(4)).toMatchObject({ ok: true, target: { type: "refill", count: 3 } });
    expect(refill(13, 2)).toMatchObject({ ok: true, target: { type: "refill", count: 24 } });
  });

  it("maps weekly refill goals to a weekly refill", () => {
    const weekly = (extra: Record<string, unknown>) =>
      need({
        goal_needs_whole_amount: false,
        goal_cadence: 2,
        goal_cadence_frequency: 2,
        ...extra,
      });
    // today is 2026-11-16 (Monday); goal_day 5 = Friday
    expect(weekly({ goal_day: 5 })).toMatchObject({
      ok: true,
      target: { type: "refill", unit: "weeks", count: 2, due: "2026-11-20" },
    });
    expect(weekly({ goal_target_date: "2026-12-03" })).toMatchObject({
      ok: true,
      target: { type: "refill", unit: "weeks", count: 2, due: "2026-12-03" },
    });
    expect(weekly({})).toMatchObject({ ok: false, code: "goal_incomplete" });
    expect(weekly({ goal_cadence_frequency: 600, goal_day: 5 })).toMatchObject({
      ok: false,
      code: "goal_unsupported",
    });
  });

  it("derives a due date from the day of the month or week where YNAB gives none", () => {
    expect(
      need({
        goal_needs_whole_amount: true,
        goal_cadence: 1,
        goal_cadence_frequency: 1,
        goal_day: 15,
      }),
    ).toMatchObject({ ok: true, target: { due: "2026-11-15" } });
    expect(
      need({
        goal_needs_whole_amount: true,
        goal_cadence: 1,
        goal_cadence_frequency: 1,
        goal_day: null,
      }),
    ).toMatchObject({ ok: true, target: { due: "2026-11-30" } });
    // 2026-11-16 is a Monday; Friday (5) is the 20th.
    expect(
      need({
        goal_needs_whole_amount: true,
        goal_cadence: 2,
        goal_cadence_frequency: 1,
        goal_day: 5,
      }),
    ).toMatchObject({ ok: true, target: { unit: "weeks", due: "2026-11-20" } });
    expect(
      need({ goal_needs_whole_amount: true, goal_cadence: 13, goal_cadence_frequency: 1 }),
    ).toMatchObject({ ok: false, code: "goal_incomplete" });
  });

  it("skips goals without amount, date or a stated mode", () => {
    expect(mapGoal({ goal_type: "TB" }, null, today)).toMatchObject({
      ok: false,
      code: "goal_incomplete",
    });
    expect(mapGoal({ goal_type: "TB" }, 0, today)).toMatchObject({ ok: false });
    expect(mapGoal({ goal_type: "TBD" }, 100, today)).toMatchObject({
      ok: false,
      code: "goal_incomplete",
    });
    expect(need({ goal_cadence: 1 })).toMatchObject({ ok: false, code: "goal_incomplete" });
    expect(mapGoal({ goal_type: "DEBT" }, null, today)).toMatchObject({
      ok: false,
      code: "goal_incomplete",
    });
    expect(mapGoal({ goal_type: "DEBT", goal_day: 5 }, 100, today)).toMatchObject({
      ok: true,
      target: { type: "set_aside", amount: 100, unit: "months", count: 1, due: "2026-11-05" },
    });
    expect(mapGoal({ goal_type: "WHAT" }, 100, today)).toMatchObject({
      ok: false,
      code: "goal_unsupported",
    });
  });

  it("uses the deprecated target month if there is no target date", () => {
    expect(
      mapGoal({ goal_type: "TBD", goal_target_month: "2027-04-01" }, 100, today),
    ).toMatchObject({
      ok: true,
      target: { month: "2027-04" },
    });
  });
});

describe("milliToMinor", () => {
  it("converts exactly by the currency's decimals", () => {
    expect(milliToMinor(12_340, 2, "x")).toBe(1234);
    expect(milliToMinor(-12_340, 2, "x")).toBe(-1234);
    expect(milliToMinor(0, 2, "x")).toBe(0);
    expect(Object.is(milliToMinor(-0, 2, "x"), 0)).toBe(true);
    expect(milliToMinor(5_000, 0, "x")).toBe(5);
    expect(milliToMinor(12_345, 3, "x")).toBe(12_345);
    expect(milliToMinor(12_345, 4, "x")).toBe(123_450);
  });

  it("refuses to round", () => {
    expect(() => milliToMinor(12_345, 2, "a payment")).toThrow(/a payment.*exactly/);
    expect(() => milliToMinor(-1, 2, "x")).toThrow(YnabMappingError);
    expect(() => milliToMinor(1_500, 0, "x")).toThrow(YnabMappingError);
  });
});

describe("debt categories", () => {
  it("links a category with a debt goal to the account its transfers go to", () => {
    const plan = map();
    const kredit = category(plan, "Kredit");
    expect(kredit.debtAccountId).toBe(account(plan, "Autokredit").id);
    expect(plan.counts.debtCategories).toBe(1);
    expect(items(plan, "debt_link_skipped")).toEqual([]);
    expect(category(plan, "Miete").debtAccountId).toBeNull();
  });

  it("keeps the scheduled loan payment a transfer in the debt category", () => {
    const plan = map();
    const loan = plan.schedules.find((s) => s.transferAccountId === account(plan, "Autokredit").id);
    expect(loan?.categoryId).toBe(category(plan, "Kredit").id);
  });

  it("doesn't link when a transaction of the category is not a transfer", () => {
    const plan = map((b) => {
      const groceries = b.transactions.find((t) => t.payee_id === "p-rewe-upper");
      if (groceries) groceries.category_id = "cat-credit";
    });
    expect(category(plan, "Kredit").debtAccountId).toBeNull();
    expect(items(plan, "debt_link_skipped").map((i) => i.subject)).toEqual(["Fixkosten · Kredit"]);
    expect(plan.counts.debtCategories).toBe(0);
    // The goal is a target all the same.
    expect(plan.targets.some((t) => t.categoryId === category(plan, "Kredit").id)).toBe(true);
  });

  it("doesn't link a category without transactions and without an account of its name", () => {
    const plan = map((b) => {
      const half = b.transactions.find((t) => t.id === "t-loan-out");
      if (half) half.category_id = null;
    });
    expect(category(plan, "Kredit").debtAccountId).toBeNull();
    expect(items(plan, "debt_link_skipped")).toHaveLength(1);
  });
});
