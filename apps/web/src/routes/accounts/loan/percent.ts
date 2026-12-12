/** Rates and percentages as people type and read them (stored as millionths of a percent). */
import {
  formatRatePercent,
  parseLocaleNumber,
  parseRatePercent,
  RATE_PER_PERCENT,
} from "@budget-budget/core";

const decimalSeparator = (locale: string) =>
  new Intl.NumberFormat(locale).formatToParts(1.1).find((p) => p.type === "decimal")?.value ?? ".";

/** "3,45" for the field of a rate. */
export const rateInputText = (rate: number, locale: string) =>
  formatRatePercent(rate, decimalSeparator(locale));

/** "3,45" for reading, with grouping where the locale has it; display only. */
export const rateDisplayText = (rate: number, locale: string) =>
  new Intl.NumberFormat(locale, { maximumFractionDigits: 6 }).format(rate / RATE_PER_PERCENT);

/**
 * Reads what was typed into a percentage field ("3,45", "3.45 %") as a stored rate; throws for
 * anything else, a negative number or more than six decimals.
 */
export function parsePercentInput(text: string, locale: string): number {
  const cleaned = text.replace("%", "").trim();
  return parseRatePercent(parseLocaleNumber(cleaned, locale));
}
