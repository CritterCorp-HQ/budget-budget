/** "500.000 €", or for a target in purchasing power: what it means and what that is today. */
import type { MonthKey } from "@budget-budget/core";
import { useTranslation } from "react-i18next";
import { useFormat } from "../../../i18n/format.ts";

export function useTargetLabel(currency: string) {
  const { t } = useTranslation();
  const { money, month } = useFormat();
  return (
    target: { amount: number; priceBasis?: string | undefined },
    /** The amount carried forward to today. */
    today: number,
  ) =>
    target.priceBasis
      ? t("investment.targetInMoneyOf", {
          amount: money(target.amount, currency),
          month: month(target.priceBasis.slice(0, 7) as MonthKey),
          today: money(today, currency),
        })
      : money(target.amount, currency);
}
