import { formatMoney, type MinorUnits, type MonthKey, parseAmountInput } from "@budget-budget/core";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { type Language, LOCALES } from "./index.ts";

/**
 * The one place for locale-aware formatting. Re-renders when the UI language changes.
 * Use this instead of calling `Intl` or `formatMoney` directly in screens.
 */
export function useFormat() {
  const { i18n } = useTranslation();
  const locale = LOCALES[i18n.language as Language] ?? LOCALES.de;

  return useMemo(() => {
    const dateTime = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
    const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });
    const month = new Intl.DateTimeFormat(locale, {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
    const monthShort = new Intl.DateTimeFormat(locale, {
      month: "short",
      year: "2-digit",
      timeZone: "UTC",
    });
    // Calendar dates ("2026-03-01") have no time zone: format them as UTC so they never shift.
    const calendarDate = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
    return {
      locale,
      /** A calendar date such as a transaction's `"2026-03-01"`. */
      calendarDate: (value: string) => calendarDate.format(new Date(`${value}T00:00:00Z`)),
      money: (amount: MinorUnits, currency: string) => formatMoney(amount, currency, locale),
      /** Parses what the user typed into an amount field; throws like `parseAmountInput`. */
      parseMoney: (input: string, currency: string) => parseAmountInput(input, currency, locale),
      date: (value: Date | string) => date.format(new Date(value)),
      dateTime: (value: Date | string) => dateTime.format(new Date(value)),
      /** "November 2026" for the budget month "2026-11". */
      month: (key: MonthKey) => month.format(new Date(`${key}-01T00:00:00Z`)),
      /** "Nov. 26" for chart axes and table headers. */
      monthShort: (key: MonthKey) => monthShort.format(new Date(`${key}-01T00:00:00Z`)),
    };
  }, [locale]);
}
