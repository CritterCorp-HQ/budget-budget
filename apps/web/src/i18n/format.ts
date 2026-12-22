import {
  evaluateAmount,
  formatMoney,
  isAmountFormula,
  type MinorUnits,
  type MonthKey,
} from "@budget-budget/core";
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
    const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
    return {
      locale,
      /** A calendar date such as a transaction's `"2026-03-01"`. */
      calendarDate: (value: string) => calendarDate.format(new Date(`${value}T00:00:00Z`)),
      money: (amount: MinorUnits, currency: string, options?: { trimWholeFraction?: boolean }) =>
        formatMoney(amount, currency, locale, options),
      /**
       * Evaluates what the user typed into an amount field (a plain amount or a formula such as
       * `12,50 + 3,20`); throws like `evaluateAmount`.
       */
      parseMoney: (input: string, currency: string) => evaluateAmount(input, currency, locale),
      /** Whether the text is a calculation rather than a plain amount. */
      isFormula: (input: string, currency: string) => isAmountFormula(input, currency, locale),
      date: (value: Date | string) => date.format(new Date(value)),
      dateTime: (value: Date | string) => dateTime.format(new Date(value)),
      /** "November 2026" for the budget month "2026-11". */
      month: (key: MonthKey) => month.format(new Date(`${key}-01T00:00:00Z`)),
      /** "Nov. 26" for chart axes and table headers. */
      monthShort: (key: MonthKey) => monthShort.format(new Date(`${key}-01T00:00:00Z`)),
      /** "vor 5 Minuten", "in 2 Stunden": distance to now in the largest fitting unit. */
      relative: (value: Date | string, now = Date.now()) => {
        const seconds = (new Date(value).getTime() - now) / 1000;
        const abs = Math.abs(seconds);
        if (abs < 45) return relative.format(0, "second");
        if (abs < 45 * 60) return relative.format(Math.round(seconds / 60), "minute");
        if (abs < 22 * 3600) return relative.format(Math.round(seconds / 3600), "hour");
        return relative.format(Math.round(seconds / 86400), "day");
      },
    };
  }, [locale]);
}
