/**
 * One-line description of a category's target ("150,31 € / Quartal", "50 € alle 2 Wochen",
 * "1.200 € bis Juni 2027"), shown with the category on the budget screen.
 */
import type { MinorUnits, MonthKey, TargetDefinition } from "@budget-budget/core";
import type { TFunction } from "i18next";

export interface SummaryFormat {
  money: (amount: MinorUnits) => string;
  /** "Juni 2027" for the budget month "2027-06". */
  month: (key: MonthKey) => string;
}

type Period = "week" | "month" | "quarter" | "halfYear" | "year";

/** The word for a period that has one ("Quartal" = 3 months), otherwise null. */
function periodWord(unit: "weeks" | "months" | "years", count: number): Period | null {
  if (unit === "weeks") return count === 1 ? "week" : null;
  if (unit === "years") return count === 1 ? "year" : null;
  if (count === 1) return "month";
  if (count === 3) return "quarter";
  if (count === 6) return "halfYear";
  if (count === 12) return "year";
  return null;
}

export function targetSummary(
  target: TargetDefinition,
  t: TFunction,
  format: SummaryFormat,
): string {
  const amount = format.money(target.amount);
  switch (target.type) {
    case "balance":
      return t("targets.summary.balance", { amount });
    case "balance_by_date":
      return t("targets.summary.balanceByDate", { amount, month: format.month(target.month) });
    case "set_aside":
    case "refill": {
      const word = periodWord(target.unit, target.count);
      const refill = target.type === "refill";
      if (word) {
        const key = refill ? "targets.summary.refill" : "targets.summary.setAside";
        return t(key, { amount, period: t(`targets.period.${word}`) });
      }
      const key = refill ? "targets.summary.refillEvery" : "targets.summary.setAsideEvery";
      return t(key, {
        amount,
        every: t(`targets.everyUnit.${target.unit}`, { count: target.count }),
      });
    }
  }
}
