import { formatMoney, type TargetDefinition } from "@budget-budget/core";
import { describe, expect, it } from "vitest";
import { i18next } from "../i18n/index.ts";
import { targetSummary } from "./target-summary.ts";

const summary = (language: "de" | "en", target: TargetDefinition) => {
  const locale = language === "de" ? "de-DE" : "en-GB";
  return targetSummary(target, i18next.getFixedT(language), {
    money: (amount) => formatMoney(amount, "EUR", locale),
    month: (key) =>
      new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(
        new Date(`${key}-01T00:00:00Z`),
      ),
  });
};
// A no-break space sits between the number and the currency sign.
const de = (target: TargetDefinition) => summary("de", target).replace(/ /g, " ");
const en = (target: TargetDefinition) => summary("en", target).replace(/ /g, " ");

const setAside = (unit: "weeks" | "months" | "years", count: number, amount = 15031) =>
  ({ type: "set_aside", amount, unit, count, due: "2026-12-01" }) as const;
const refill = (unit: "weeks" | "months" | "years", count: number, amount = 40000) =>
  ({ type: "refill", amount, unit, count, due: "2026-12-01" }) as const;

describe("targetSummary", () => {
  it("describes a balance and a balance by date", () => {
    expect(de({ type: "balance", amount: 500000 })).toBe("Guthaben 5.000,00 €");
    expect(de({ type: "balance_by_date", amount: 120000, month: "2027-06" })).toBe(
      "1.200,00 € bis Juni 2027",
    );
    expect(en({ type: "balance_by_date", amount: 120000, month: "2027-06" })).toBe(
      "€1,200.00 by June 2027",
    );
  });

  it("uses a word for the common set-aside periods", () => {
    expect(de(setAside("weeks", 1))).toBe("150,31 € / Woche");
    expect(de(setAside("months", 1))).toBe("150,31 € / Monat");
    expect(de(setAside("months", 3))).toBe("150,31 € / Quartal");
    expect(de(setAside("months", 6))).toBe("150,31 € / Halbjahr");
    expect(de(setAside("months", 12))).toBe("150,31 € / Jahr");
    expect(de(setAside("years", 1))).toBe("150,31 € / Jahr");
    expect(en(setAside("months", 3))).toBe("€150.31 / quarter");
    expect(en(setAside("months", 6))).toBe("€150.31 / half-year");
  });

  it("falls back to 'every N units'", () => {
    expect(de(setAside("weeks", 2, 5000))).toBe("50,00 € alle 2 Wochen");
    expect(de(setAside("months", 2))).toBe("150,31 € alle 2 Monate");
    expect(de(setAside("months", 18))).toBe("150,31 € alle 18 Monate");
    expect(de(setAside("years", 2))).toBe("150,31 € alle 2 Jahre");
    expect(en(setAside("weeks", 2, 5000))).toBe("€50.00 every 2 weeks");
  });

  it("describes a refill target", () => {
    expect(de(refill("months", 1))).toBe("auffüllen auf 400,00 € / Monat");
    expect(de(refill("months", 3))).toBe("auffüllen auf 400,00 € / Quartal");
    expect(de(refill("weeks", 1))).toBe("auffüllen auf 400,00 € / Woche");
    expect(de(refill("weeks", 2))).toBe("auffüllen auf 400,00 € alle 2 Wochen");
    expect(en(refill("months", 1))).toBe("refill to €400.00 / month");
  });
});
