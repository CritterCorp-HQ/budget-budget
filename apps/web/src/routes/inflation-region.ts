/** Names and sources of the regions a price index is offered for. */
import { alpha2Of, INFLATION_AGGREGATES } from "@budget-budget/core";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useFormat } from "../i18n/format.ts";

export type Aggregate = (typeof INFLATION_AGGREGATES)[number];

export const isAggregate = (code: string): code is Aggregate =>
  (INFLATION_AGGREGATES as readonly string[]).includes(code);

/** The IMF dataset a region's index comes from. */
export const datasetUrl = (code: string) =>
  `https://data.imf.org/en/datasets/IMF.STA:${isAggregate(code) && code !== "G163" ? "CPI_WCA" : "CPI"}`;

export function useRegionName() {
  const { t } = useTranslation();
  const { locale } = useFormat();
  const countries = useMemo(() => new Intl.DisplayNames([locale], { type: "region" }), [locale]);
  return useCallback(
    (code: string) => {
      if (isAggregate(code)) return t(`inflation.regions.${code}`);
      const alpha2 = alpha2Of(code);
      return (alpha2 && countries.of(alpha2)) || code;
    },
    [t, countries],
  );
}
