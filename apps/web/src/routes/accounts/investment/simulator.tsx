/**
 * The simulator: what a different savings rate, a one-off payment or withdrawal and a different
 * return would change. Nothing is saved or applied.
 */
import {
  compareInvestmentScenario,
  type InvestmentProjection,
  type InvestmentProjectionInput,
  type InvestmentRange,
  type InvestmentScenario,
  type MonthKey,
  rangeOn,
} from "@budget-budget/core";
import { Paper, SimpleGrid, Stack, Text, TextInput, Title } from "@mantine/core";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AmountInput } from "../../../amount-input.tsx";
import { useFormat } from "../../../i18n/format.ts";
import { parsePercentInput, rateInputText } from "../loan/percent.ts";
import { termText } from "../loan/term-text.ts";
import { nextSavingsDate } from "./model.ts";

const isDate = (text: string) => /^\d{4}-\d{2}-\d{2}$/.test(text);

export function Simulator({
  input,
  plan,
  scenarioProjection,
  range,
  reached,
  onScenario,
  currency,
}: {
  input: InvestmentProjectionInput;
  plan: InvestmentProjection;
  /** The projection of the scenario this reported, if any. */
  scenarioProjection: InvestmentProjection | undefined;
  /** The range around the scenario, in the money shown. */
  range?: InvestmentRange | undefined;
  /** "amount" target: when the scenario's paths reach it. */
  reached?: InvestmentRange["reached"] | undefined;
  onScenario: (scenario: InvestmentScenario | undefined) => void;
  currency: string;
}) {
  const { t } = useTranslation();
  const { locale, parseMoney, money, month, calendarDate } = useFormat();

  const [savingsText, setSavingsText] = useState("");
  const [savingsFrom, setSavingsFrom] = useState(() =>
    nextSavingsDate(input.today, input.savings.day),
  );
  const [oneOffText, setOneOffText] = useState("");
  const [oneOffDate, setOneOffDate] = useState(input.today);
  const [rateText, setRateText] = useState("");
  const [growthText, setGrowthText] = useState("");

  const parsed = useMemo(() => {
    const amount = (text: string, allow: { negative: boolean; zero: boolean }) => {
      if (text.trim() === "") return { value: undefined, error: false };
      try {
        const value = parseMoney(text, currency);
        if ((value < 0 && !allow.negative) || (value === 0 && !allow.zero)) {
          return { value: undefined, error: true };
        }
        return { value, error: false };
      } catch {
        return { value: undefined, error: true };
      }
    };
    const savings = amount(savingsText, { negative: false, zero: true });
    const oneOff = amount(oneOffText, { negative: true, zero: false });
    let rate: number | undefined;
    let rateError = false;
    if (rateText.trim() !== "") {
      try {
        rate = parsePercentInput(rateText, locale);
      } catch {
        rateError = true;
      }
    }
    let growth: number | undefined;
    let growthError = false;
    if (growthText.trim() !== "") {
      try {
        growth = parsePercentInput(growthText, locale);
      } catch {
        growthError = true;
      }
    }
    const savingsDateOk = isDate(savingsFrom);
    const oneOffDateOk = isDate(oneOffDate);
    const scenario: InvestmentScenario | undefined =
      (savings.value !== undefined && savingsDateOk) ||
      (oneOff.value !== undefined && oneOff.value !== 0 && oneOffDateOk) ||
      rate !== undefined ||
      growth !== undefined
        ? {
            ...(savings.value !== undefined &&
              savingsDateOk && { savings: { amount: savings.value, from: savingsFrom } }),
            ...(oneOff.value !== undefined &&
              oneOff.value !== 0 &&
              oneOffDateOk && { oneOff: { date: oneOffDate, amount: oneOff.value } }),
            ...(rate !== undefined && { rate }),
            ...(growth !== undefined && { growth }),
          }
        : undefined;
    return {
      scenario,
      savingsError: savings.error,
      oneOffError: oneOff.error,
      rateError,
      growthError,
      savingsDateOk,
      oneOffDateOk,
    };
  }, [
    savingsText,
    savingsFrom,
    oneOffText,
    oneOffDate,
    rateText,
    growthText,
    parseMoney,
    currency,
    locale,
  ]);

  const scenarioKey = JSON.stringify(parsed.scenario ?? null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reported when its content changes
  useEffect(() => onScenario(parsed.scenario), [scenarioKey]);
  // Leaving the screen takes the scenario out of the chart.
  useEffect(() => () => onScenario(undefined), [onScenario]);

  const diff = scenarioProjection
    ? compareInvestmentScenario(plan, scenarioProjection, input.balance)
    : undefined;
  const amountTarget = plan.target.kind === "amount";
  const spread = range && rangeOn(range, plan.endDate);
  const reachedLabel = (date: string | null) =>
    date ? monthLabel(date) : t("investment.simulator.never");
  const monthLabel = (date: string) => month(date.slice(0, 7) as MonthKey);

  return (
    <Paper withBorder p="md">
      <Stack gap="md">
        <div>
          <Title order={4}>{t("investment.simulator.title")}</Title>
          <Text size="sm" c="dimmed">
            {t("investment.simulator.intro")}
          </Text>
        </div>
        <SimpleGrid cols={{ base: 1, sm: 2, lg: 4 }} spacing="md">
          <AmountInput
            label={t("investment.simulator.newSavings")}
            description={t("investment.simulator.nowSaving", {
              amount: money(input.savings.amount, currency),
            })}
            currency={currency}
            error={parsed.savingsError ? t("investment.dialog.amountInvalid") : undefined}
            value={savingsText}
            onValueChange={setSavingsText}
          />
          <TextInput
            type="date"
            label={t("investment.simulator.savingsFrom")}
            error={parsed.savingsDateOk ? undefined : t("investment.dialog.dateInvalid")}
            value={savingsFrom}
            onChange={(e) => setSavingsFrom(e.currentTarget.value)}
          />
          <AmountInput
            label={t("investment.simulator.oneOff")}
            description={t("investment.simulator.oneOffHint")}
            currency={currency}
            error={parsed.oneOffError ? t("investment.dialog.amountInvalid") : undefined}
            value={oneOffText}
            onValueChange={setOneOffText}
          />
          <TextInput
            type="date"
            label={t("investment.simulator.oneOffDate")}
            error={parsed.oneOffDateOk ? undefined : t("investment.dialog.dateInvalid")}
            value={oneOffDate}
            onChange={(e) => setOneOffDate(e.currentTarget.value)}
          />
        </SimpleGrid>
        <SimpleGrid cols={{ base: 1, sm: 2, lg: 4 }} spacing="md">
          <TextInput
            label={t("investment.simulator.rate")}
            description={t("investment.simulator.rateHint", {
              rate: input.rate === null ? "–" : rateInputText(input.rate, locale),
            })}
            inputMode="decimal"
            rightSection={<Text size="sm">%</Text>}
            error={parsed.rateError ? t("investment.dialog.rateInvalid") : undefined}
            value={rateText}
            onChange={(e) => setRateText(e.currentTarget.value)}
          />
          <TextInput
            label={t("investment.simulator.growth")}
            description={t("investment.simulator.growthHint", {
              rate: rateInputText(input.savings.growth?.rate ?? 0, locale),
            })}
            inputMode="decimal"
            rightSection={<Text size="sm">%</Text>}
            error={parsed.growthError ? t("investment.dialog.rateInvalid") : undefined}
            value={growthText}
            onChange={(e) => setGrowthText(e.currentTarget.value)}
          />
        </SimpleGrid>

        {scenarioProjection && diff ? (
          <Stack gap="xs">
            {amountTarget ? (
              <SimpleGrid cols={{ base: 2, sm: 3 }} spacing="md">
                <Result
                  label={t("investment.simulator.reachedOn")}
                  value={
                    scenarioProjection.reachedDate
                      ? monthLabel(scenarioProjection.reachedDate)
                      : t("investment.simulator.never")
                  }
                />
                <Result
                  label={t("investment.simulator.timeDifference")}
                  value={
                    diff.monthsEarlier === null
                      ? "–"
                      : diff.monthsEarlier === 0
                        ? t("investment.simulator.same")
                        : termText(t, Math.abs(diff.monthsEarlier))
                  }
                  hint={
                    diff.monthsEarlier === null || diff.monthsEarlier === 0
                      ? undefined
                      : t(
                          diff.monthsEarlier > 0
                            ? "investment.simulator.earlier"
                            : "investment.simulator.later",
                        )
                  }
                />
              </SimpleGrid>
            ) : (
              <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="md">
                <Result
                  label={t("investment.simulator.endValue", { date: calendarDate(plan.endDate) })}
                  value={money(plan.endValue + diff.value, currency)}
                />
                <Result
                  label={t("investment.simulator.differenceValue")}
                  value={money(diff.value, currency)}
                />
                <Result
                  label={t("investment.simulator.endGain")}
                  value={money(scenarioProjection.addedGain, currency)}
                />
                <Result
                  label={t("investment.simulator.differenceGain")}
                  value={money(diff.gain, currency)}
                />
              </SimpleGrid>
            )}
            {(amountTarget ? reached : spread) && (
              <Text size="sm">
                {amountTarget && reached
                  ? t("investment.header.reachedRange", {
                      early: reachedLabel(reached.early),
                      late: reachedLabel(reached.late),
                    })
                  : spread &&
                    t("investment.header.valueRange", {
                      low: money(spread.low, currency),
                      high: money(spread.high, currency),
                    })}
              </Text>
            )}
            <Text size="xs" c="dimmed">
              {t("investment.simulator.notApplied")}
            </Text>
          </Stack>
        ) : (
          <Text size="sm" c="dimmed">
            {t("investment.simulator.empty")}
          </Text>
        )}
      </Stack>
    </Paper>
  );
}

function Result({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string | undefined;
}) {
  return (
    <div>
      <Text size="xs" c="dimmed">
        {label}
      </Text>
      <Text fw={600}>{value}</Text>
      {hint && (
        <Text size="xs" c="dimmed">
          {hint}
        </Text>
      )}
    </div>
  );
}
