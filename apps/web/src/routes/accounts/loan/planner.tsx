/**
 * The planner: what a special repayment and/or a different monthly payment would change, and
 * whether investing the money instead would be better. Nothing is saved or applied.
 */
import {
  compareScenario,
  compareWithInvesting,
  type MonthKey,
  type Projection,
  type ProjectionInput,
  RATE_PER_PERCENT,
  type Scenario,
  wholeMonthsBetween,
} from "@budget-budget/core";
import { LineChart } from "@mantine/charts";
import {
  Group,
  Paper,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AmountInput } from "../../../amount-input.tsx";
import { useFormat } from "../../../i18n/format.ts";
import { usedReturn } from "../investment/model.ts";
import { investmentQuery } from "../investment/queries.ts";
import { accountsQuery } from "../queries.ts";
import { parsePercentInput, rateInputText } from "./percent.ts";
import { termText } from "./term-text.ts";

/** Capital gains tax with solidarity surcharge, no church tax: 26.375 %. */
const DEFAULT_TAX = 26_375_000;
const DEFAULT_RETURN = 5 * RATE_PER_PERCENT;

export function Planner({
  workspaceId,
  input,
  current,
  scenarioProjection,
  onScenario,
  currency,
}: {
  workspaceId: string;
  input: ProjectionInput;
  current: Projection;
  /** The projection of the scenario this reported, if any. */
  scenarioProjection: Projection | undefined;
  onScenario: (scenario: Scenario | undefined) => void;
  currency: string;
}) {
  const { t } = useTranslation();
  const { locale, parseMoney, money, month } = useFormat();
  const principalMode = input.payment.kind === "principal";

  const [specialText, setSpecialText] = useState("");
  const [specialDate, setSpecialDate] = useState(input.today);
  const [paymentText, setPaymentText] = useState("");
  const [invest, setInvest] = useState(false);
  const [returnText, setReturnText] = useState(rateInputText(DEFAULT_RETURN, locale));
  // The return can be taken from an investment or savings account (BB-30).
  const client = useQueryClient();
  const accounts = useQuery(accountsQuery(workspaceId));
  const investmentAccounts = (accounts.data?.accounts ?? []).filter(
    (a) => a.type === "investment" || a.type === "savings",
  );
  const [fromAccount, setFromAccount] = useState<string | null>(null);
  const [fromAccountNote, setFromAccountNote] = useState<string | null>(null);
  const takeReturnFrom = async (accountId: string | null) => {
    setFromAccount(accountId);
    setFromAccountNote(null);
    if (!accountId) return;
    try {
      const view = await client.fetchQuery(investmentQuery(workspaceId, accountId));
      const used = usedReturn(view);
      if (used) setReturnText(rateInputText(used.rate, locale));
      else setFromAccountNote(t("loan.planner.fromAccountNone"));
    } catch {
      setFromAccountNote(t("loan.planner.fromAccountNone"));
    }
  };
  const [taxText, setTaxText] = useState(rateInputText(DEFAULT_TAX, locale));

  const parsed = useMemo(() => {
    const positive = (text: string) => {
      if (text.trim() === "") return { value: undefined, error: false };
      try {
        const value = parseMoney(text, currency);
        return value > 0 ? { value, error: false } : { value: undefined, error: true };
      } catch {
        return { value: undefined, error: true };
      }
    };
    const special = positive(specialText);
    const payment = positive(paymentText);
    const dateOk = /^\d{4}-\d{2}-\d{2}$/.test(specialDate);
    const scenario: Scenario | undefined =
      (special.value !== undefined && dateOk) || payment.value !== undefined
        ? {
            ...(special.value !== undefined &&
              dateOk && { special: { date: specialDate, amount: special.value } }),
            ...(payment.value !== undefined && { amount: payment.value }),
          }
        : undefined;
    return { scenario, specialError: special.error, paymentError: payment.error, dateOk };
  }, [specialText, specialDate, paymentText, parseMoney, currency]);

  const scenarioKey = JSON.stringify(parsed.scenario ?? null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reported when its content changes
  useEffect(() => onScenario(parsed.scenario), [scenarioKey]);
  // Leaving the screen takes the scenario out of the chart.
  useEffect(() => () => onScenario(undefined), [onScenario]);

  const rates = useMemo(() => {
    try {
      return {
        returnRate: parsePercentInput(returnText, locale),
        taxRate: parsePercentInput(taxText, locale),
      };
    } catch {
      return null;
    }
  }, [returnText, taxText, locale]);

  const comparison = useMemo(
    () =>
      invest && rates && scenarioProjection
        ? compareWithInvesting({
            today: input.today,
            current,
            scenario: scenarioProjection,
            ...rates,
          })
        : null,
    [invest, rates, scenarioProjection, current, input.today],
  );

  const diff = scenarioProjection ? compareScenario(current, scenarioProjection) : undefined;
  const kind = parsed.scenario?.special
    ? parsed.scenario.amount !== undefined
      ? "both"
      : "special"
    : "payment";

  return (
    <Paper withBorder p="md">
      <Stack gap="md">
        <div>
          <Title order={4}>{t("loan.planner.title")}</Title>
          <Text size="sm" c="dimmed">
            {t("loan.planner.intro")}
          </Text>
        </div>
        <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="md">
          <AmountInput
            label={t("loan.planner.special")}
            currency={currency}
            error={parsed.specialError ? t("loan.dialog.amountInvalid") : undefined}
            value={specialText}
            onValueChange={setSpecialText}
          />
          <TextInput
            type="date"
            label={t("loan.planner.specialDate")}
            error={parsed.dateOk ? undefined : t("loan.planner.dateInvalid")}
            value={specialDate}
            onChange={(e) => setSpecialDate(e.currentTarget.value)}
          />
          <AmountInput
            label={t(principalMode ? "loan.planner.newPrincipal" : "loan.planner.newPayment")}
            description={t("loan.planner.nowPaying", {
              amount: money(input.payment.amount, currency),
            })}
            currency={currency}
            error={parsed.paymentError ? t("loan.dialog.amountInvalid") : undefined}
            value={paymentText}
            onValueChange={setPaymentText}
          />
        </SimpleGrid>

        {scenarioProjection && diff ? (
          <Stack gap="xs">
            <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="md">
              <Result
                label={t("loan.planner.newTerm")}
                value={
                  scenarioProjection.payoffDate
                    ? termText(t, wholeMonthsBetween(input.today, scenarioProjection.payoffDate))
                    : t("loan.planner.never")
                }
              />
              <Result
                label={t("loan.planner.newPayoff")}
                value={
                  scenarioProjection.payoffDate
                    ? month(scenarioProjection.payoffDate.slice(0, 7) as MonthKey)
                    : "–"
                }
              />
              <Result
                label={t("loan.planner.totalInterest")}
                value={money(scenarioProjection.totalInterest, currency)}
              />
              <Result
                label={t("loan.planner.saved")}
                value={money(diff.interestSaved, currency)}
                color={diff.interestSaved > 0 ? "teal" : undefined}
                hint={
                  diff.monthsSaved !== null && diff.monthsSaved > 0
                    ? t("loan.planner.earlier", { term: termText(t, diff.monthsSaved) })
                    : undefined
                }
              />
            </SimpleGrid>
            <Text size="xs" c="dimmed">
              {t("loan.planner.notApplied")}
            </Text>

            <Switch
              label={t("loan.planner.invest")}
              description={t("loan.planner.investHint")}
              checked={invest}
              onChange={(e) => setInvest(e.currentTarget.checked)}
            />
            {invest && (
              <Stack gap="sm">
                {investmentAccounts.length > 0 && (
                  <Select
                    label={t("loan.planner.fromAccount")}
                    description={fromAccountNote ?? t("loan.planner.fromAccountHint")}
                    placeholder={t("loan.planner.fromAccountPlaceholder")}
                    clearable
                    data={investmentAccounts.map((a) => ({ value: a.id, label: a.name }))}
                    value={fromAccount}
                    onChange={takeReturnFrom}
                  />
                )}
                <Group align="flex-start" grow>
                  <TextInput
                    label={t("loan.planner.returnRate")}
                    inputMode="decimal"
                    rightSection={<Text size="sm">%</Text>}
                    error={rates ? undefined : t("loan.dialog.rateInvalid")}
                    value={returnText}
                    onChange={(e) => setReturnText(e.currentTarget.value)}
                  />
                  <TextInput
                    label={t("loan.planner.taxRate")}
                    description={t("loan.planner.taxHint")}
                    inputMode="decimal"
                    rightSection={<Text size="sm">%</Text>}
                    error={rates ? undefined : t("loan.dialog.rateInvalid")}
                    value={taxText}
                    onChange={(e) => setTaxText(e.currentTarget.value)}
                  />
                </Group>
                {rates && !comparison && (
                  <Text size="sm" c="dimmed">
                    {t("loan.planner.compareUnavailable")}
                  </Text>
                )}
                {comparison && (
                  <Stack gap="xs">
                    <Text fw={600} c={comparison.difference >= 0 ? "teal" : "blue"}>
                      {comparison.difference === 0
                        ? t("loan.planner.even")
                        : t(
                            comparison.difference > 0
                              ? "loan.planner.repayWins"
                              : "loan.planner.investWins",
                            {
                              kind: t(`loan.planner.kinds.${kind}`),
                              amount: money(Math.abs(comparison.difference), currency),
                              date: month(comparison.atDate.slice(0, 7) as MonthKey),
                            },
                          )}
                    </Text>
                    <Text size="xs" c="dimmed">
                      {t("loan.planner.compareDetail", {
                        repay: money(comparison.repay.value, currency),
                        invest: money(comparison.invest.value, currency),
                        date: month(comparison.atDate.slice(0, 7) as MonthKey),
                      })}
                    </Text>
                    <LineChart
                      h={200}
                      dataKey="month"
                      data={comparison.series.map((point) => ({
                        month: month(point.month as MonthKey),
                        repay: point.repay,
                        invest: point.invest,
                      }))}
                      series={[
                        { name: "repay", label: t("loan.planner.seriesRepay"), color: "teal.6" },
                        { name: "invest", label: t("loan.planner.seriesInvest"), color: "blue.6" },
                      ]}
                      curveType="linear"
                      withDots={false}
                      withLegend
                      legendProps={{ verticalAlign: "bottom", height: 40 }}
                      valueFormatter={(value) => money(value, currency)}
                      yAxisProps={{ width: 84 }}
                    />
                  </Stack>
                )}
              </Stack>
            )}
          </Stack>
        ) : (
          <Text size="sm" c="dimmed">
            {t("loan.planner.empty")}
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
  color,
}: {
  label: string;
  value: string;
  hint?: string | undefined;
  color?: string | undefined;
}) {
  return (
    <div>
      <Text size="xs" c="dimmed">
        {label}
      </Text>
      <Text fw={600} {...(color && { c: color })}>
        {value}
      </Text>
      {hint && (
        <Text size="xs" c="dimmed">
          {hint}
        </Text>
      )}
    </div>
  );
}
