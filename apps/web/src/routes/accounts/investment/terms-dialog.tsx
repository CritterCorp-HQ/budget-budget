/** The "Bearbeiten" dialog of the investment terms: return, return booking, savings and plan target. */
import {
  addMonthsClamped,
  BOOKING_FREQUENCIES,
  type BookingFrequency,
  SAVINGS_MODES,
  type SavingsMode,
  TARGET_KINDS,
  type TargetKind,
} from "@budget-budget/core";
import {
  Alert,
  Button,
  Group,
  Modal,
  NumberInput,
  Radio,
  Select,
  Stack,
  Switch,
  Text,
  TextInput,
} from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { AmountInput } from "../../../amount-input.tsx";
import { useFormat } from "../../../i18n/format.ts";
import { parsePercentInput, rateInputText } from "../loan/percent.ts";
import { plain } from "../plain-amount.ts";
import { monthlySavings, monthName, schedulesAvailable } from "./model.ts";
import { InvestmentApiError, type InvestmentView, useSaveInvestmentTerms } from "./queries.ts";

export function InvestmentTermsDialog({
  workspaceId,
  accountId,
  currency,
  view,
  onClose,
}: {
  workspaceId: string;
  accountId: string;
  currency: string;
  view: InvestmentView;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { locale, parseMoney, money } = useFormat();
  const save = useSaveInvestmentTerms(workspaceId, accountId);
  const terms = view.terms;
  const available = schedulesAvailable(view.schedules);

  const [expected, setExpected] = useState(
    terms?.expectedReturn != null ? rateInputText(terms.expectedReturn, locale) : "",
  );
  const [volatility, setVolatility] = useState(
    terms?.expectedVolatility != null ? rateInputText(terms.expectedVolatility, locale) : "",
  );
  const [frequency, setFrequency] = useState<BookingFrequency>(
    terms?.bookingFrequency ?? "monthly",
  );
  const [bookingDay, setBookingDay] = useState<number | string>(terms?.bookingDay ?? 1);
  const [auto, setAuto] = useState(terms?.autoBooking ?? !view.bankLinked);
  const [mode, setMode] = useState<SavingsMode>(
    terms?.savingsMode ?? (available ? "schedules" : "fixed"),
  );
  const [amount, setAmount] = useState(
    terms?.savingsAmount != null ? plain(terms.savingsAmount, currency) : "0",
  );
  const [savingsDay, setSavingsDay] = useState<number | string>(terms?.savingsDay ?? 1);
  const [growth, setGrowth] = useState(
    terms?.savingsGrowth ? rateInputText(terms.savingsGrowth, locale) : "",
  );
  const [growthMonth, setGrowthMonth] = useState(terms?.savingsGrowthMonth ?? 1);
  const [kind, setKind] = useState<TargetKind>(terms?.targetKind ?? "default");
  const [targetAmount, setTargetAmount] = useState(
    terms?.targetAmount ? plain(terms.targetAmount, currency) : "",
  );
  const [targetReal, setTargetReal] = useState(Boolean(terms?.targetPriceBasis));
  const [targetDate, setTargetDate] = useState(terms?.targetDate ?? "");
  const [errors, setErrors] = useState<{
    rate?: string;
    volatility?: string;
    amount?: string;
    growth?: string;
    target?: string;
    form?: string;
  }>({});
  const hasReturn = expected.trim() !== "";

  const changeMode = (next: SavingsMode) => {
    // Switching from the schedules to a fixed amount starts from what is saved now.
    if (next === "fixed" && mode === "schedules") {
      const current = monthlySavings(view).amount;
      setAmount(plain(current, currency));
    }
    setMode(next);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const next: typeof errors = {};
    let expectedReturn: number | null = null;
    if (hasReturn) {
      try {
        expectedReturn = parsePercentInput(expected, locale);
      } catch {
        next.rate = t("investment.dialog.rateInvalid");
      }
    }
    let expectedVolatility: number | null = null;
    if (volatility.trim() !== "") {
      try {
        expectedVolatility = parsePercentInput(volatility, locale);
      } catch {
        next.volatility = t("investment.dialog.rateInvalid");
      }
    }
    let savingsAmount: number | null = null;
    if (mode === "fixed") {
      try {
        savingsAmount = parseMoney(amount, currency);
        if (savingsAmount < 0) throw new RangeError("negative");
      } catch {
        next.amount = t("investment.dialog.amountInvalid");
      }
    }
    let savingsGrowth = 0;
    if (growth.trim() !== "") {
      try {
        savingsGrowth = parsePercentInput(growth, locale);
      } catch {
        next.growth = t("investment.dialog.rateInvalid");
      }
    }
    let planAmount: number | null = null;
    if (kind === "amount") {
      try {
        planAmount = parseMoney(targetAmount, currency);
        if (planAmount <= 0) throw new RangeError("not positive");
      } catch {
        next.target = t("investment.dialog.amountInvalid");
      }
    }
    if (kind === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
      next.target = t("investment.dialog.dateInvalid");
    }
    setErrors(next);
    if (next.rate || next.volatility || next.amount || next.growth || next.target) return;
    try {
      await save.mutateAsync({
        expectedReturn,
        expectedVolatility,
        bookingFrequency: frequency,
        bookingDay: Number(bookingDay) || 1,
        autoBooking: auto,
        savingsMode: mode,
        savingsAmount,
        savingsDay: Number(savingsDay) || 1,
        savingsGrowth,
        savingsGrowthMonth: growthMonth,
        targetKind: kind,
        targetAmount: planAmount,
        targetReal: kind === "amount" && targetReal,
        targetDate: kind === "date" ? targetDate : null,
      });
      onClose();
    } catch (error) {
      setErrors({
        form:
          error instanceof InvestmentApiError && error.code === "schedules_unavailable"
            ? t("investment.dialog.schedulesUnavailableSave")
            : t("investment.dialog.failed"),
      });
    }
  };

  return (
    <Modal opened onClose={onClose} title={t("investment.dialog.title")} size="lg">
      <form onSubmit={submit}>
        <Stack gap="md">
          <TextInput
            label={t("investment.dialog.expectedReturn")}
            description={t("investment.dialog.expectedReturnHint")}
            inputMode="decimal"
            autoComplete="off"
            data-autofocus
            rightSection={<Text size="sm">%</Text>}
            error={errors.rate}
            value={expected}
            onChange={(e) => setExpected(e.currentTarget.value)}
          />

          <TextInput
            label={t("investment.dialog.expectedVolatility")}
            description={t("investment.dialog.expectedVolatilityHint")}
            inputMode="decimal"
            autoComplete="off"
            rightSection={<Text size="sm">%</Text>}
            error={errors.volatility}
            value={volatility}
            onChange={(e) => setVolatility(e.currentTarget.value)}
          />

          <Group align="flex-start" grow>
            <Select
              label={t("investment.dialog.frequency")}
              allowDeselect={false}
              data={BOOKING_FREQUENCIES.map((value) => ({
                value,
                label: t(`investment.dialog.frequencies.${value}`),
              }))}
              value={frequency}
              onChange={(value) => value && setFrequency(value as BookingFrequency)}
            />
            <NumberInput
              label={t("investment.dialog.bookingDay")}
              min={1}
              max={31}
              allowDecimal={false}
              value={bookingDay}
              onChange={setBookingDay}
            />
          </Group>
          <Switch
            label={t("investment.dialog.auto")}
            description={
              !hasReturn
                ? t("investment.dialog.autoNeedsReturn")
                : view.bankLinked
                  ? t("investment.dialog.autoBank")
                  : t("investment.dialog.autoHint")
            }
            disabled={!hasReturn}
            checked={auto && hasReturn}
            onChange={(e) => setAuto(e.currentTarget.checked)}
          />

          <Radio.Group
            label={t("investment.dialog.savingsMode")}
            value={mode}
            onChange={(value) => changeMode(value as SavingsMode)}
          >
            <Stack gap="xs" mt="xs">
              {SAVINGS_MODES.map((value) => (
                <Radio
                  key={value}
                  value={value}
                  disabled={value === "schedules" && !available}
                  label={t(`investment.dialog.modes.${value}`)}
                  description={
                    value === "schedules"
                      ? available
                        ? t("investment.dialog.schedulesInfo", {
                            count: view.schedules.monthly.length,
                            amount: money(view.schedules.total, currency),
                            day: view.schedules.day,
                          })
                        : t("investment.dialog.schedulesUnavailable")
                      : t("investment.dialog.fixedHint")
                  }
                />
              ))}
            </Stack>
          </Radio.Group>
          {mode === "fixed" && (
            <Group align="flex-start" grow>
              <AmountInput
                label={t("investment.dialog.savingsAmount")}
                currency={currency}
                error={errors.amount}
                value={amount}
                onValueChange={setAmount}
              />
              <NumberInput
                label={t("investment.dialog.savingsDay")}
                min={1}
                max={31}
                allowDecimal={false}
                value={savingsDay}
                onChange={setSavingsDay}
              />
            </Group>
          )}

          <Group align="flex-start" grow>
            <TextInput
              label={t("investment.dialog.growth")}
              description={t("investment.dialog.growthHint")}
              inputMode="decimal"
              autoComplete="off"
              rightSection={<Text size="sm">%</Text>}
              error={errors.growth}
              value={growth}
              onChange={(e) => setGrowth(e.currentTarget.value)}
            />
            <Select
              label={t("investment.dialog.growthMonth")}
              description={t("investment.dialog.growthMonthHint")}
              allowDeselect={false}
              data={Array.from({ length: 12 }, (_, i) => ({
                value: String(i + 1),
                label: monthName(i + 1, locale),
              }))}
              value={String(growthMonth)}
              onChange={(value) => value && setGrowthMonth(Number(value))}
            />
          </Group>

          <Radio.Group
            label={t("investment.dialog.target")}
            description={t("investment.dialog.targetHint")}
            value={kind}
            onChange={(value) => setKind(value as TargetKind)}
          >
            <Stack gap="xs" mt="xs">
              {TARGET_KINDS.map((value) => (
                <Radio key={value} value={value} label={t(`investment.dialog.targets.${value}`)} />
              ))}
            </Stack>
          </Radio.Group>
          {kind === "amount" && (
            <Stack gap="xs">
              <AmountInput
                label={t("investment.dialog.targetAmount")}
                currency={currency}
                error={errors.target}
                value={targetAmount}
                onValueChange={setTargetAmount}
              />
              <Switch
                label={t("investment.dialog.targetReal")}
                description={t("investment.dialog.targetRealHint")}
                checked={targetReal}
                onChange={(e) => setTargetReal(e.currentTarget.checked)}
              />
            </Stack>
          )}
          {kind === "date" && (
            <Group align="flex-start" grow>
              <TextInput
                type="date"
                label={t("investment.dialog.targetDate")}
                error={errors.target}
                value={targetDate}
                onChange={(e) => setTargetDate(e.currentTarget.value)}
              />
              <NumberInput
                label={t("investment.dialog.targetInYears")}
                description={t("investment.dialog.targetInYearsHint")}
                min={1}
                max={80}
                allowDecimal={false}
                value=""
                onChange={(years) => {
                  if (typeof years === "number" && years >= 1) {
                    setTargetDate(addMonthsClamped(view.today, years * 12));
                  }
                }}
              />
            </Group>
          )}
          {errors.form && (
            <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
              {errors.form}
            </Alert>
          )}
          <Group justify="flex-end">
            <Button variant="subtle" onClick={onClose}>
              {t("accounts.menu.cancel")}
            </Button>
            <Button type="submit" loading={save.isPending}>
              {t("accounts.menu.save")}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
