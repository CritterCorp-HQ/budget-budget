/** The "Bearbeiten" dialog of the loan terms: rate, interest booking and how the loan is repaid. */
import {
  BOOKING_FREQUENCIES,
  type BookingFrequency,
  PAYMENT_MODES,
  type PaymentMode,
  RATE_PERIODS,
  type RatePeriod,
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
import { plain } from "../plain-amount.ts";
import { schedulesAvailable } from "./model.ts";
import { parsePercentInput, rateInputText } from "./percent.ts";
import { LoanApiError, type LoanView, useSaveLoanTerms } from "./queries.ts";

/** What the amount fields are prefilled with when the mode changes: the payment computed so far. */
export interface PaymentPrefill {
  payment: number | null;
  principal: number | null;
}

export function LoanTermsDialog({
  workspaceId,
  accountId,
  currency,
  view,
  prefill,
  onClose,
}: {
  workspaceId: string;
  accountId: string;
  currency: string;
  view: LoanView;
  prefill: PaymentPrefill;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { locale, parseMoney, money } = useFormat();
  const save = useSaveLoanTerms(workspaceId, accountId);
  const terms = view.terms;
  const available = schedulesAvailable(view.schedules);

  const [rate, setRate] = useState(terms ? rateInputText(terms.interestRate, locale) : "");
  const [ratePeriod, setRatePeriod] = useState<RatePeriod>(terms?.ratePeriod ?? "year");
  const [frequency, setFrequency] = useState<BookingFrequency>(
    terms?.bookingFrequency ?? "monthly",
  );
  const [bookingDay, setBookingDay] = useState<number | string>(terms?.bookingDay ?? 1);
  const [auto, setAuto] = useState(terms?.autoBooking ?? !view.bankLinked);
  const [mode, setMode] = useState<PaymentMode>(
    terms?.paymentMode ?? (available ? "schedules" : "annuity"),
  );
  const [amount, setAmount] = useState(
    terms?.paymentAmount ? plain(terms.paymentAmount, currency) : "",
  );
  const [paymentDay, setPaymentDay] = useState<number | string>(terms?.paymentDay ?? 1);
  const [errors, setErrors] = useState<{ rate?: string; amount?: string; form?: string }>({});

  const changeMode = (next: PaymentMode) => {
    const previous = mode;
    setMode(next);
    // Switching away from the schedules starts from what is being paid now.
    if (next !== "schedules" && (previous === "schedules" || amount.trim() === "")) {
      const value = next === "principal" ? prefill.principal : prefill.payment;
      if (value && value > 0) setAmount(plain(value, currency));
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const next: typeof errors = {};
    let interestRate = 0;
    try {
      interestRate = parsePercentInput(rate, locale);
    } catch {
      next.rate = t("loan.dialog.rateInvalid");
    }
    let paymentAmount: number | null = null;
    if (mode !== "schedules") {
      try {
        paymentAmount = parseMoney(amount, currency);
        if (paymentAmount <= 0) throw new RangeError("not positive");
      } catch {
        next.amount = t("loan.dialog.amountInvalid");
      }
    }
    setErrors(next);
    if (next.rate || next.amount) return;
    try {
      await save.mutateAsync({
        interestRate,
        ratePeriod,
        bookingFrequency: frequency,
        bookingDay: Number(bookingDay) || 1,
        autoBooking: auto,
        paymentMode: mode,
        paymentAmount,
        paymentDay: Number(paymentDay) || 1,
      });
      onClose();
    } catch (error) {
      setErrors({
        form:
          error instanceof LoanApiError && error.code === "schedules_unavailable"
            ? t("loan.dialog.schedulesUnavailableSave")
            : t("loan.dialog.failed"),
      });
    }
  };

  return (
    <Modal opened onClose={onClose} title={t("loan.dialog.title")} size="lg">
      <form onSubmit={submit}>
        <Stack gap="md">
          <Group align="flex-start" grow>
            <TextInput
              label={t("loan.dialog.rate")}
              inputMode="decimal"
              autoComplete="off"
              data-autofocus
              rightSection={<Text size="sm">%</Text>}
              error={errors.rate}
              value={rate}
              onChange={(e) => setRate(e.currentTarget.value)}
            />
            <Select
              label={t("loan.dialog.ratePeriod")}
              allowDeselect={false}
              data={RATE_PERIODS.map((value) => ({
                value,
                label: t(`loan.dialog.ratePeriods.${value}`),
              }))}
              value={ratePeriod}
              onChange={(value) => value && setRatePeriod(value as RatePeriod)}
            />
          </Group>

          <Group align="flex-start" grow>
            <Select
              label={t("loan.dialog.frequency")}
              allowDeselect={false}
              data={BOOKING_FREQUENCIES.map((value) => ({
                value,
                label: t(`loan.dialog.frequencies.${value}`),
              }))}
              value={frequency}
              onChange={(value) => value && setFrequency(value as BookingFrequency)}
            />
            <NumberInput
              label={t("loan.dialog.bookingDay")}
              min={1}
              max={31}
              allowDecimal={false}
              value={bookingDay}
              onChange={setBookingDay}
            />
          </Group>
          <Switch
            label={t("loan.dialog.auto")}
            description={view.bankLinked ? t("loan.dialog.autoBank") : t("loan.dialog.autoHint")}
            checked={auto}
            onChange={(e) => setAuto(e.currentTarget.checked)}
          />

          <Radio.Group
            label={t("loan.dialog.paymentMode")}
            value={mode}
            onChange={(value) => changeMode(value as PaymentMode)}
          >
            <Stack gap="xs" mt="xs">
              {PAYMENT_MODES.map((value) => (
                <Radio
                  key={value}
                  value={value}
                  disabled={value === "schedules" && !available}
                  label={t(`loan.dialog.modes.${value}`)}
                  description={
                    value === "schedules"
                      ? available
                        ? t("loan.dialog.schedulesInfo", {
                            count: view.schedules.monthly.length,
                            amount: money(view.schedules.total, currency),
                            day: view.schedules.day,
                          })
                        : t("loan.dialog.schedulesUnavailable")
                      : t(`loan.dialog.modeHints.${value}`)
                  }
                />
              ))}
            </Stack>
          </Radio.Group>
          {mode !== "schedules" && (
            <Group align="flex-start" grow>
              <AmountInput
                label={t(mode === "principal" ? "loan.dialog.principal" : "loan.dialog.payment")}
                currency={currency}
                error={errors.amount}
                value={amount}
                onValueChange={setAmount}
              />
              <NumberInput
                label={t("loan.dialog.paymentDay")}
                min={1}
                max={31}
                allowDecimal={false}
                value={paymentDay}
                onChange={setPaymentDay}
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
