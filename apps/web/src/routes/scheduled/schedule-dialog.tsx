/** Creates or edits a scheduled transaction (docs/adr/0013-scheduled-transactions.md). */
import { categoryLabel, transferCategoryAllowed } from "@budget-budget/core";
import {
  Alert,
  Autocomplete,
  Button,
  Group,
  Modal,
  NumberInput,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  TextInput,
} from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AmountInput } from "../../amount-input.tsx";
import { plainAmount } from "../../budget-screen/data.ts";
import { useFormat } from "../../i18n/format.ts";
import {
  ApiError,
  accountsQuery,
  type CategoryList,
  entryCategoriesQuery,
  type Payee,
  payeesQuery,
} from "../accounts/queries.ts";
import { todayIso } from "../accounts/transaction-form.tsx";
import {
  CUSTOM_UNITS,
  type CustomUnit,
  frequencyOf,
  PRESETS,
  type Preset,
  presetOf,
} from "./frequency.ts";
import { useFrequencyLabel } from "./labels.ts";
import { type ScheduleRow, useScheduledMutations } from "./queries.ts";
import styles from "./schedule-dialog.module.css";

/** Mounted fresh per use (keyed by the caller), so the state starts clean. */
export function ScheduleDialog({
  workspaceId,
  currency,
  schedule,
  defaultAccountId,
  onClose,
}: {
  workspaceId: string;
  currency: string;
  /** The schedule to edit; none = a new one. */
  schedule?: ScheduleRow | undefined;
  defaultAccountId?: string | undefined;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { parseMoney, locale } = useFormat();
  const frequencyLabel = useFrequencyLabel();
  const mutations = useScheduledMutations(workspaceId);
  const accounts = useQuery(accountsQuery(workspaceId, true)).data?.accounts ?? [];
  const categories: CategoryList | undefined = useQuery(entryCategoriesQuery(workspaceId)).data;
  const payees: Payee[] = useQuery(payeesQuery(workspaceId)).data?.payees ?? [];

  const initialFrequency = schedule ? presetOf(schedule.frequency) : undefined;
  const [accountId, setAccountId] = useState(
    schedule?.accountId ?? defaultAccountId ?? accounts.find((a) => !a.closedAt)?.id ?? null,
  );
  const [date, setDate] = useState(schedule?.nextDate ?? todayIso());
  const [preset, setPreset] = useState<Preset>(initialFrequency?.preset ?? "monthly");
  const [customInterval, setCustomInterval] = useState(initialFrequency?.custom.interval ?? "1");
  const [customUnit, setCustomUnit] = useState<CustomUnit>(
    initialFrequency?.custom.unit ?? "month",
  );
  const [endDate, setEndDate] = useState(schedule?.endDate ?? "");
  const [direction, setDirection] = useState<"out" | "in">(
    schedule && schedule.amount > 0 ? "in" : "out",
  );
  const [amount, setAmount] = useState(
    schedule ? plainAmount(Math.abs(schedule.amount), currency, locale) : "",
  );
  const [transferId, setTransferId] = useState<string | null>(schedule?.transferAccountId ?? null);
  const [payee, setPayee] = useState(schedule?.payeeName ?? "");
  const [categoryId, setCategoryId] = useState<string | null>(schedule?.categoryId ?? null);
  const [memo, setMemo] = useState(schedule?.memo ?? "");
  const [errors, setErrors] = useState<{ date?: string; amount?: string; account?: string }>({});
  const [failed, setFailed] = useState(false);
  const pending = mutations.create.isPending || mutations.update.isPending;

  const account = accounts.find((a) => a.id === accountId);
  const target = accounts.find((a) => a.id === transferId);
  const categoryAllowed = target
    ? transferCategoryAllowed(account?.onBudget ?? true, target.onBudget)
    : (account?.onBudget ?? true);

  // Debt categories (ADR 0020): the category is a transfer to its loan account and vice versa.
  const debtCategories = useMemo(
    () => categories?.groups.flatMap((g) => g.categories).filter((c) => c.debtAccountId) ?? [],
    [categories],
  );
  const lockedDebt =
    target && account?.onBudget
      ? debtCategories.find((c) => c.debtAccountId === target.id)
      : undefined;

  const accountData = accounts
    .filter((a) => !a.closedAt || a.id === schedule?.accountId)
    .map((a) => ({ value: a.id, label: a.name }));
  const targetData = accounts
    .filter((a) => a.id !== accountId && (!a.closedAt || a.id === schedule?.transferAccountId))
    .map((a) => ({ value: a.id, label: a.name }));
  const categoryData = useMemo(() => {
    if (!categories) return [];
    return [
      { value: categories.income.id, label: t("transactions.readyToAssign") },
      ...categories.groups
        .map((group) => ({
          group: group.name,
          items: group.categories
            .filter((c) => !c.hidden || c.id === (lockedDebt?.id ?? categoryId))
            .map((c) => ({ value: c.id, label: categoryLabel(c) })),
        }))
        .filter((group) => group.items.length > 0),
    ];
  }, [categories, categoryId, lockedDebt?.id, t]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const next: typeof errors = {};
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) next.date = t("transactions.errors.date");
    if (!accountId) next.account = t("transactions.errors.account");
    let parsed = 0;
    if (amount.trim() === "") {
      next.amount = t("transactions.errors.amountRequired");
    } else {
      try {
        parsed = parseMoney(amount, currency);
        if (parsed < 0) next.amount = t("transactions.errors.amountNegative");
      } catch {
        next.amount = t("transactions.errors.amountInvalid");
      }
    }
    if (endDate && !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) next.date = t("transactions.errors.date");
    else if (endDate && endDate < date) next.date = t("scheduled.errors.endBeforeStart");
    setErrors(next);
    setFailed(false);
    if (Object.keys(next).length > 0 || !accountId) return;

    const frequency = frequencyOf(preset, { interval: customInterval, unit: customUnit }) ?? {
      unit: "once" as const,
      interval: 1,
    };
    const signed = direction === "out" ? -parsed : parsed;
    const common = {
      accountId,
      date,
      frequency,
      amount: signed === 0 ? 0 : signed,
      categoryId: lockedDebt ? lockedDebt.id : categoryAllowed ? categoryId : null,
      memo: memo.trim(),
    };
    const trimmedPayee = payee.trim();
    try {
      if (schedule) {
        await mutations.update.mutateAsync({
          id: schedule.id,
          ...common,
          endDate: endDate || null,
          transferAccountId: transferId,
          ...(transferId || trimmedPayee === "" ? { payeeId: null } : { payeeName: trimmedPayee }),
        });
      } else {
        await mutations.create.mutateAsync({
          ...common,
          ...(endDate && { endDate }),
          ...(transferId
            ? { transferAccountId: transferId }
            : trimmedPayee !== "" && { payeeName: trimmedPayee }),
        });
      }
      onClose();
    } catch (e) {
      setFailed(true);
      if (e instanceof ApiError && e.code === "account_closed")
        setErrors({ account: t("scheduled.errors.closed") });
    }
  };

  return (
    <Modal
      opened
      onClose={onClose}
      title={schedule ? t("scheduled.editTitle") : t("scheduled.addTitle")}
      size="lg"
    >
      <form onSubmit={submit}>
        <Stack>
          <Group grow align="flex-start">
            <Select
              label={t("transactions.account")}
              allowDeselect={false}
              data={accountData}
              value={accountId}
              error={errors.account}
              onChange={(value) => {
                setAccountId(value);
                const picked = accounts.find((a) => a.id === value);
                if (picked && !picked.onBudget) setCategoryId(null);
                if (value === transferId) setTransferId(null);
              }}
            />
            <TextInput
              type="date"
              label={schedule ? t("scheduled.nextDate") : t("scheduled.firstDate")}
              data-autofocus
              value={date}
              error={errors.date}
              onChange={(e) => setDate(e.currentTarget.value)}
            />
          </Group>
          <Group grow align="flex-start">
            <Select
              label={t("transactions.repeat")}
              allowDeselect={false}
              data={PRESETS.map((p) => ({
                value: p,
                label:
                  p === "never"
                    ? t("scheduled.once")
                    : p === "custom"
                      ? t("transactions.repeatCustom")
                      : frequencyLabel(frequencyOf(p, { interval: "1", unit: "month" })),
              }))}
              value={preset}
              onChange={(value) => value && setPreset(value as Preset)}
            />
            <TextInput
              type="date"
              label={t("scheduled.endDate")}
              description={t("scheduled.endDateHint")}
              disabled={preset === "never"}
              value={preset === "never" ? "" : endDate}
              onChange={(e) => setEndDate(e.currentTarget.value)}
            />
          </Group>
          {preset === "custom" && (
            <Group grow align="flex-end">
              <NumberInput
                label={t("scheduled.every")}
                min={1}
                max={1000}
                allowDecimal={false}
                allowNegative={false}
                value={customInterval}
                onChange={(value) => setCustomInterval(String(value))}
              />
              <Select
                aria-label={t("scheduled.unit")}
                allowDeselect={false}
                data={CUSTOM_UNITS.map((u) => ({ value: u, label: t(`scheduled.units.${u}`) }))}
                value={customUnit}
                onChange={(value) => value && setCustomUnit(value as CustomUnit)}
              />
            </Group>
          )}
          <SimpleGrid cols={{ base: 1, xs: 2 }} verticalSpacing="xs" className={styles.direction}>
            <SegmentedControl
              aria-label={t("scheduled.direction")}
              data={[
                { value: "out", label: t("transactions.outflow") },
                { value: "in", label: t("transactions.inflow") },
              ]}
              value={direction}
              onChange={(value) => setDirection(value as typeof direction)}
            />
            <AmountInput
              label={t("scheduled.amount")}
              styles={{ input: { textAlign: "right" } }}
              currency={currency}
              value={amount}
              error={errors.amount}
              onValueChange={setAmount}
            />
          </SimpleGrid>
          <Select
            label={t("scheduled.transferTo")}
            description={t("scheduled.transferHint")}
            clearable
            data={targetData}
            value={transferId}
            onChange={(value) => {
              setTransferId(value);
              const other = accounts.find((a) => a.id === value);
              if (other && !transferCategoryAllowed(account?.onBudget ?? true, other.onBudget)) {
                setCategoryId(null);
              }
              const debt = account?.onBudget
                ? debtCategories.find((c) => c.debtAccountId === value)
                : undefined;
              if (debt) setCategoryId(debt.id);
              else if (debtCategories.some((c) => c.id === categoryId)) setCategoryId(null);
            }}
          />
          {!transferId && (
            <Autocomplete
              label={t("transactions.payee")}
              data={payees.map((p) => p.name)}
              limit={8}
              autoComplete="off"
              value={payee}
              onChange={setPayee}
            />
          )}
          <Select
            label={t("transactions.category")}
            searchable
            clearable
            nothingFoundMessage={t("transactions.emptyFiltered")}
            placeholder={
              categoryAllowed
                ? t("transactions.uncategorized")
                : account?.onBudget === false
                  ? t("transactions.noCategoryNeeded")
                  : t("transactions.noCategoryForTransfer")
            }
            disabled={!categoryAllowed || Boolean(lockedDebt)}
            {...(lockedDebt && {
              description: t("debt.locked", { category: categoryLabel(lockedDebt) }),
            })}
            data={categoryData}
            value={lockedDebt ? lockedDebt.id : categoryAllowed ? categoryId : null}
            onChange={(value) => {
              setCategoryId(value);
              const debt = debtCategories.find((c) => c.id === value);
              if (debt?.debtAccountId) setTransferId(debt.debtAccountId);
            }}
          />
          <TextInput
            label={t("transactions.memo")}
            autoComplete="off"
            value={memo}
            maxLength={1000}
            onChange={(e) => setMemo(e.currentTarget.value)}
          />
          {failed && (
            <Alert icon={<IconAlertTriangle size={18} />} color="danger">
              {t("scheduled.saveFailed")}
            </Alert>
          )}
          <Group justify="flex-end">
            <Button variant="subtle" onClick={onClose}>
              {t("transactions.cancel")}
            </Button>
            <Button type="submit" loading={pending}>
              {t("transactions.save")}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
