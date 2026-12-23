/**
 * The withdrawal plan ("Entnahmeplan"): how long the money lasts with a monthly withdrawal after
 * taxes, or what can be withdrawn for a given time. The inputs act immediately; editors can save
 * them (docs/adr/0104-withdrawal-plan-and-taxes.md).
 */
import {
  addMonthsClamped,
  CHURCH_TAX_RATES,
  type ChurchTax,
  DEFAULT_BASE_RATE,
  DEFAULT_SAVER_ALLOWANCE,
  MAX_WITHDRAWAL_YEARS,
  type PriceModel,
  planWithdrawals,
  priceRatio,
  scaleByRatio,
  TAX_KINDS,
  type TaxKind,
  withdrawalForYears,
  withdrawalYears,
} from "@budget-budget/core";
import {
  Alert,
  Button,
  Checkbox,
  Group,
  NumberInput,
  Paper,
  ScrollArea,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AmountInput } from "../../../amount-input.tsx";
import { useFormat } from "../../../i18n/format.ts";
import theme from "../../../theme.module.css";
import { parsePercentInput, rateInputText } from "../loan/percent.ts";
import { termText } from "../loan/term-text.ts";
import { plain } from "../plain-amount.ts";
import { inflationOf, usedReturn, withdrawalStart } from "./model.ts";
import { type InvestmentView, useSaveWithdrawalPlan, type WithdrawalPlanInput } from "./queries.ts";

const MODES = ["amount", "duration"] as const;
const isDate = (text: string) => /^\d{4}-\d{2}-\d{2}$/.test(text);
const firstOfNextMonth = (today: string) => addMonthsClamped(`${today.slice(0, 7)}-01`, 1);

export function WithdrawalPanel({
  workspaceId,
  accountId,
  accountType,
  view,
  currency,
  real,
  canEdit,
}: {
  workspaceId: string;
  accountId: string;
  accountType: string;
  view: InvestmentView;
  currency: string;
  /** Results in today's purchasing power. */
  real: boolean;
  canEdit: boolean;
}) {
  const { t } = useTranslation();
  const { locale, parseMoney, money } = useFormat();
  const save = useSaveWithdrawalPlan(workspaceId, accountId);
  const saved = view.withdrawalPlan;

  const [mode, setMode] = useState(saved?.mode ?? "amount");
  const [amount, setAmount] = useState(saved?.amount ? plain(saved.amount, currency) : "");
  const [years, setYears] = useState<number | string>(saved?.years ?? 25);
  const [start, setStart] = useState(
    saved?.startDate && saved.startDate > view.today
      ? saved.startDate
      : firstOfNextMonth(view.today),
  );
  const [rateText, setRateText] = useState(
    saved?.returnRate != null ? rateInputText(saved.returnRate, locale) : "",
  );
  const [indexed, setIndexed] = useState(saved?.indexed ?? true);
  const [kind, setKind] = useState<TaxKind>(
    saved?.taxKind ?? (accountType === "savings" ? "interest" : "equity"),
  );
  const [churchTax, setChurchTax] = useState<ChurchTax>(saved?.churchTax ?? 0);
  const [allowanceText, setAllowanceText] = useState(
    plain(saved?.allowance ?? DEFAULT_SAVER_ALLOWANCE, currency),
  );
  const [baseText, setBaseText] = useState(
    rateInputText(saved?.baseRate ?? DEFAULT_BASE_RATE, locale),
  );

  const used = usedReturn(view);
  const parsed = useMemo(() => {
    const percent = (text: string) => {
      try {
        return parsePercentInput(text, locale);
      } catch {
        return null;
      }
    };
    const amountOf = (text: string, min: number) => {
      try {
        const value = parseMoney(text, currency);
        return value >= min ? value : null;
      } catch {
        return null;
      }
    };
    const net = mode === "amount" && amount.trim() !== "" ? amountOf(amount, 1) : null;
    const duration =
      typeof years === "number" && years >= 1 && years <= MAX_WITHDRAWAL_YEARS ? years : null;
    const ownRate = rateText.trim() === "" ? null : percent(rateText);
    const allowance = amountOf(allowanceText, 0);
    const baseRate = baseText.trim() === "" ? 0 : percent(baseText);
    const errors = {
      amount: mode === "amount" && amount.trim() !== "" && net === null,
      years: mode === "duration" && duration === null,
      start: !(isDate(start) && start > view.today),
      rate: rateText.trim() !== "" && ownRate === null,
      allowance: allowance === null,
      base: baseRate === null,
    };
    const complete =
      !Object.values(errors).some(Boolean) && (mode === "amount" ? net !== null : true);
    const plan: WithdrawalPlanInput | null =
      complete && allowance !== null && baseRate !== null
        ? {
            mode,
            amount: mode === "amount" ? net : null,
            years: mode === "duration" ? duration : null,
            startDate: start,
            returnRate: ownRate,
            indexed,
            taxKind: kind,
            churchTax,
            allowance,
            baseRate,
          }
        : null;
    return { plan, errors };
  }, [
    mode,
    amount,
    years,
    start,
    rateText,
    indexed,
    kind,
    churchTax,
    allowanceText,
    baseText,
    locale,
    parseMoney,
    currency,
    view.today,
  ]);

  const rate = parsed.plan?.returnRate ?? used?.rate ?? null;
  const result = useMemo(() => {
    const plan = parsed.plan;
    if (!plan || rate === null || !plan.startDate) return null;
    const at = withdrawalStart(view, plan.startDate);
    // An indexed amount is meant in today's money and has grown until the start.
    const prices: PriceModel = { rate: view.expectedInflation };
    const toStart = plan.indexed ? priceRatio(prices, view.today, plan.startDate) : 1;
    const base = {
      start: plan.startDate,
      ...at,
      rate,
      increase: plan.indexed ? view.expectedInflation : 0,
      tax: {
        kind: plan.taxKind,
        churchTax: plan.churchTax,
        allowance: plan.allowance,
        baseRate: plan.baseRate,
      },
    };
    const net = plan.amount
      ? scaleByRatio(plan.amount, toStart)
      : withdrawalForYears(base, plan.years ?? 1);
    const run = planWithdrawals(
      { ...base, net },
      plan.years ? plan.years * 12 : MAX_WITHDRAWAL_YEARS * 12,
    );
    const todaysNet = plan.amount ?? scaleByRatio(net, 1 / toStart);
    return { ...at, net, todaysNet, run };
  }, [parsed.plan, rate, view]);

  const rows = useMemo(() => {
    if (!result) return [];
    const inflation = inflationOf(view);
    return withdrawalYears(result.run.steps).map((row) => {
      if (!real) return row;
      const last = result.run.steps.findLast((s) => s.date.startsWith(row.year));
      const ratio = last ? priceRatio(inflation, last.date, view.today) : 1;
      return {
        ...row,
        net: scaleByRatio(row.net, ratio),
        tax: scaleByRatio(row.tax, ratio),
        value: scaleByRatio(row.value, ratio),
      };
    });
  }, [result, real, view]);

  const lasts = result
    ? result.run.depleted
      ? termText(t, result.run.months)
      : t("investment.withdrawal.longer", { years: MAX_WITHDRAWAL_YEARS })
    : "";
  const firstTax = rows.length > 1 ? rows[1] : rows[0];
  const percentError = t("investment.dialog.rateInvalid");
  const amountError = t("investment.dialog.amountInvalid");

  return (
    <Paper withBorder p="md">
      <Stack gap="md">
        <Group justify="space-between" align="flex-start">
          <div>
            <Title order={4}>{t("investment.withdrawal.title")}</Title>
            <Text size="sm" c="dimmed">
              {t("investment.withdrawal.intro")}
            </Text>
          </div>
          <SegmentedControl
            size="xs"
            value={mode}
            onChange={(value) => setMode(value as (typeof MODES)[number])}
            data={MODES.map((value) => ({
              value,
              label: t(`investment.withdrawal.mode.${value}`),
            }))}
          />
        </Group>
        <SimpleGrid cols={{ base: 1, sm: 2, lg: 4 }} spacing="md">
          {mode === "amount" ? (
            <AmountInput
              label={t("investment.withdrawal.amount")}
              description={t("investment.withdrawal.amountHint")}
              currency={currency}
              error={parsed.errors.amount ? amountError : undefined}
              value={amount}
              onValueChange={setAmount}
            />
          ) : (
            <NumberInput
              label={t("investment.withdrawal.years")}
              description={t("investment.withdrawal.yearsHint")}
              min={1}
              max={MAX_WITHDRAWAL_YEARS}
              allowDecimal={false}
              value={years}
              onChange={setYears}
            />
          )}
          <TextInput
            type="date"
            label={t("investment.withdrawal.start")}
            description={t("investment.withdrawal.startHint")}
            error={parsed.errors.start ? t("investment.dialog.dateInvalid") : undefined}
            value={start}
            onChange={(e) => setStart(e.currentTarget.value)}
          />
          <TextInput
            label={t("investment.withdrawal.rate")}
            description={t("investment.withdrawal.rateHint", {
              rate: used ? rateInputText(used.rate, locale) : "–",
            })}
            inputMode="decimal"
            rightSection={<Text size="sm">%</Text>}
            error={parsed.errors.rate ? percentError : undefined}
            value={rateText}
            onChange={(e) => setRateText(e.currentTarget.value)}
          />
          <Checkbox
            label={t("investment.withdrawal.indexed")}
            description={t("investment.withdrawal.indexedHint", {
              rate: rateInputText(view.expectedInflation, locale),
            })}
            checked={indexed}
            onChange={(e) => setIndexed(e.currentTarget.checked)}
          />
        </SimpleGrid>
        <SimpleGrid cols={{ base: 1, sm: 2, lg: 4 }} spacing="md">
          <Select
            label={t("investment.withdrawal.taxKind")}
            data={TAX_KINDS.map((value) => ({
              value,
              label: t(`investment.withdrawal.kind.${value}`),
            }))}
            allowDeselect={false}
            value={kind}
            onChange={(value) => value && setKind(value as TaxKind)}
          />
          <Select
            label={t("investment.withdrawal.churchTax")}
            data={CHURCH_TAX_RATES.map((value) => ({
              value: String(value),
              label: value === 0 ? t("investment.withdrawal.noChurchTax") : `${value} %`,
            }))}
            allowDeselect={false}
            value={String(churchTax)}
            onChange={(value) => value && setChurchTax(Number(value) as ChurchTax)}
          />
          <AmountInput
            label={t("investment.withdrawal.allowance")}
            description={t("investment.withdrawal.allowanceHint")}
            currency={currency}
            error={parsed.errors.allowance ? amountError : undefined}
            value={allowanceText}
            onValueChange={setAllowanceText}
          />
          {kind !== "interest" && (
            <TextInput
              label={t("investment.withdrawal.baseRate")}
              description={t("investment.withdrawal.baseRateHint")}
              inputMode="decimal"
              rightSection={<Text size="sm">%</Text>}
              error={parsed.errors.base ? percentError : undefined}
              value={baseText}
              onChange={(e) => setBaseText(e.currentTarget.value)}
            />
          )}
        </SimpleGrid>

        {result ? (
          <Stack gap="sm">
            <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="md">
              {mode === "amount" ? (
                <Result label={t("investment.withdrawal.lasts")} value={lasts} />
              ) : (
                <Result
                  label={t("investment.withdrawal.monthly")}
                  value={money(result.todaysNet, currency)}
                  hint={
                    result.todaysNet !== result.net
                      ? t("investment.withdrawal.atStart", {
                          amount: money(result.net, currency),
                        })
                      : undefined
                  }
                />
              )}
              <Result
                label={t("investment.withdrawal.startValue")}
                value={money(result.value, currency)}
                hint={t("investment.withdrawal.ofWhichGain", {
                  amount: money(Math.max(0, result.value - result.basis), currency),
                })}
              />
              <Result
                label={t("investment.withdrawal.totalTax")}
                value={money(result.run.totalTax, currency)}
                hint={
                  firstTax &&
                  t("investment.withdrawal.taxInYear", {
                    year: firstTax.year,
                    amount: money(firstTax.tax, currency),
                  })
                }
              />
              <Result
                label={t("investment.withdrawal.totalNet")}
                value={money(result.run.totalNet, currency)}
              />
            </SimpleGrid>
            {rows.length > 0 && (
              <ScrollArea.Autosize mah={320}>
                <Table stickyHeader className={theme.tabular}>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>{t("investment.withdrawal.year")}</Table.Th>
                      <Table.Th ta="right">{t("investment.withdrawal.net")}</Table.Th>
                      <Table.Th ta="right">{t("investment.withdrawal.tax")}</Table.Th>
                      <Table.Th ta="right">{t("investment.withdrawal.remaining")}</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {rows.map((row) => (
                      <Table.Tr key={row.year}>
                        <Table.Td>{row.year}</Table.Td>
                        <Table.Td ta="right">{money(row.net, currency)}</Table.Td>
                        <Table.Td ta="right">{money(row.tax, currency)}</Table.Td>
                        <Table.Td ta="right">{money(row.value, currency)}</Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </ScrollArea.Autosize>
            )}
            <Text size="xs" c="dimmed">
              {t(real ? "investment.withdrawal.noteReal" : "investment.withdrawal.note")}
            </Text>
          </Stack>
        ) : (
          <Text size="sm" c="dimmed">
            {t(rate === null ? "investment.withdrawal.needRate" : "investment.withdrawal.empty")}
          </Text>
        )}

        {save.isError && (
          <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
            {t("investment.withdrawal.saveFailed")}
          </Alert>
        )}
        {canEdit && (
          <Group>
            <Button
              variant="default"
              disabled={!parsed.plan}
              loading={save.isPending}
              onClick={() => parsed.plan && save.mutate(parsed.plan)}
            >
              {t("investment.withdrawal.save")}
            </Button>
          </Group>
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
