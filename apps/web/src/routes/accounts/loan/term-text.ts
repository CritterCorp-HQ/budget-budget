import type { TFunction } from "i18next";

/** "5 Jahre, 3 Monate" for a number of months; zero parts are left out. */
export function termText(t: TFunction, months: number): string {
  const years = Math.floor(months / 12);
  const rest = months % 12;
  const parts = [
    ...(years > 0 ? [t("loan.term.years", { count: years })] : []),
    ...(rest > 0 || years === 0 ? [t("loan.term.months", { count: rest })] : []),
  ];
  return parts.join(", ");
}
