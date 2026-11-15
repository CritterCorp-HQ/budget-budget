/** Formatting and colors shared by the report charts. */
import type { MonthKey } from "@budget-budget/core";
import { useMemo } from "react";
import { useFormat } from "../../i18n/format.ts";

const COLORS = [
  "teal.6",
  "blue.6",
  "orange.6",
  "grape.6",
  "cyan.6",
  "pink.6",
  "lime.6",
  "indigo.6",
  "yellow.6",
  "violet.6",
  "green.6",
  "red.6",
];
export const NONE_COLOR = "gray.6";
export const colorAt = (index: number) => COLORS[index % COLORS.length] ?? NONE_COLOR;

/** `useFormat` plus what the reports need: percentages from basis points and short month names. */
export function useChartFormat() {
  const format = useFormat();
  return useMemo(() => {
    const percent = new Intl.NumberFormat(format.locale, {
      style: "percent",
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    });
    return {
      money: format.money,
      /** Display only: basis points (1/100 %) as "12,3 %". */
      percent: (basisPoints: number) => percent.format(basisPoints / 10000),
      monthShort: (key: MonthKey) => format.monthShort(key),
    };
  }, [format]);
}
