/**
 * The transaction entry form: one row of fields used both for new entries (top of the register)
 * and for editing an existing transaction in place. Keyboard-first: Enter saves, Tab walks the
 * fields, Escape clears (or cancels an edit), +/− move the date.
 */

import { transferCategoryAllowed } from "@budget-budget/core";
import {
  ActionIcon,
  Autocomplete,
  Button,
  Flex,
  NumberInput,
  Select,
  Text,
  TextInput,
  Tooltip,
} from "@mantine/core";
import { IconTrash } from "@tabler/icons-react";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFormat } from "../../i18n/format.ts";
import {
  CUSTOM_UNITS,
  type CustomUnit,
  frequencyOf,
  PRESETS,
  type Preset,
  presetOf,
} from "../scheduled/frequency.ts";
import { useFrequencyLabel } from "../scheduled/labels.ts";
import type { Account, CategoryList, Payee, TransactionInput, TransactionRow } from "./queries.ts";

export const todayIso = () => {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

export function shiftDay(iso: string, days: number) {
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return iso;
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

interface Props {
  mode: "new" | "edit";
  currency: string;
  /** Accounts that can be chosen. */
  accounts: Account[];
  /** All accounts of the budget (closed ones included): the possible targets of a transfer. */
  transferAccounts: Account[];
  categories: CategoryList | undefined;
  payees: Payee[];
  /** Account preselected for a new entry. */
  defaultAccountId: string | undefined;
  /** Show the account selector (the all-accounts view, and always when editing). */
  showAccount: boolean;
  initial?: TransactionRow | undefined;
  /** Refill the form with an entry the server rejected. */
  restore?: { nonce: number; input: TransactionInput } | undefined;
  onSubmit: (input: TransactionInput) => void;
  onCancel?: (() => void) | undefined;
  onDelete?: (() => void) | undefined;
  autoFocus?: boolean;
}

interface Fields {
  date: string;
  accountId: string;
  payee: string;
  categoryId: string | null;
  memo: string;
  outflow: string;
  inflow: string;
  /** Repetition of a new entry (a schedule); "never" = a plain transaction. */
  preset: Preset;
  customInterval: string;
  customUnit: CustomUnit;
}

type Errors = Partial<Record<"date" | "account" | "amount", string>>;

export function TransactionForm(props: Props) {
  const { t } = useTranslation();
  const { parseMoney, calendarDate } = useFormat();
  const frequencyLabel = useFrequencyLabel();
  const { mode, currency, accounts, transferAccounts, categories, payees, initial, restore } =
    props;
  const transferLabel = (name: string) => t("transactions.transferOption", { account: name });
  const payeeRef = useRef<HTMLInputElement>(null);
  const dateRef = useRef<HTMLInputElement>(null);

  const blank = (): Fields => ({
    date: todayIso(),
    accountId: props.defaultAccountId ?? accounts[0]?.id ?? "",
    payee: "",
    categoryId: null,
    memo: "",
    outflow: "",
    inflow: "",
    preset: "never",
    customInterval: "1",
    customUnit: "month",
  });
  const fromRow = (row: TransactionRow): Fields => ({
    date: row.date,
    accountId: row.accountId,
    payee: row.isTransfer ? transferLabel(row.transferAccountName ?? "") : (row.payeeName ?? ""),
    categoryId: row.categoryId,
    memo: row.memo,
    outflow: row.amount < 0 ? plain(-row.amount, currency) : "",
    inflow: row.amount >= 0 ? plain(row.amount, currency) : "",
    preset: "never",
    customInterval: "1",
    customUnit: "month",
  });

  const [fields, setFields] = useState<Fields>(() => (initial ? fromRow(initial) : blank()));
  const [errors, setErrors] = useState<Errors>({});
  // Until the category is picked by hand, it follows the payee's remembered one.
  const [categoryTouched, setCategoryTouched] = useState(Boolean(initial?.categoryId));
  const set = (patch: Partial<Fields>) => setFields((f) => ({ ...f, ...patch }));

  // The default account follows navigation between accounts (new entries only).
  useEffect(() => {
    if (mode === "new" && props.defaultAccountId) {
      setFields((f) => ({ ...f, accountId: props.defaultAccountId as string }));
    }
  }, [mode, props.defaultAccountId]);

  const restoreNonce = restore?.nonce;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new failure (nonce) refills
  useEffect(() => {
    if (!restore) return;
    const { input } = restore;
    setFields({
      date: input.date,
      accountId: input.accountId,
      payee:
        input.payeeName ??
        (input.transferAccountId
          ? transferLabel(
              transferAccounts.find((a) => a.id === input.transferAccountId)?.name ?? "",
            )
          : ""),
      categoryId: input.categoryId,
      memo: input.memo,
      outflow: input.amount < 0 ? plain(-input.amount, currency) : "",
      inflow: input.amount >= 0 ? plain(input.amount, currency) : "",
      ...(input.repeat
        ? (({ preset, custom }) => ({
            preset,
            customInterval: custom.interval,
            customUnit: custom.unit,
          }))(presetOf(input.repeat))
        : { preset: "never" as const, customInterval: "1", customUnit: "month" as const }),
    });
    setCategoryTouched(true);
  }, [restoreNonce]);

  const account = accounts.find((a) => a.id === fields.accountId);
  const onBudget = account?.onBudget ?? true;

  // Transfer targets are offered as "Umbuchung: <account>" next to the payees; typing or picking
  // exactly such an entry makes the transaction a transfer.
  const transferOptions = useMemo(
    () =>
      transferAccounts
        .filter(
          (a) => a.id !== fields.accountId && (!a.closedAt || a.id === initial?.transferAccountId),
        )
        .map((a) => ({
          account: a,
          label: t("transactions.transferOption", { account: a.name }),
        })),
    [transferAccounts, fields.accountId, initial?.transferAccountId, t],
  );
  const transferTarget = transferOptions.find((o) => o.label === fields.payee)?.account;
  const categoryAllowed = transferTarget
    ? transferCategoryAllowed(onBudget, transferTarget.onBudget)
    : onBudget;

  const categoryData = useMemo(() => {
    if (!categories) return [];
    const keep = fields.categoryId;
    return [
      { value: categories.income.id, label: t("transactions.readyToAssign") },
      ...categories.groups
        .filter((group) => !group.hidden)
        .map((group) => ({
          group: group.name,
          items: group.categories
            .filter((c) => !c.hidden || c.id === keep)
            .map((c) => ({ value: c.id, label: c.name })),
        }))
        .filter((group) => group.items.length > 0),
    ];
  }, [categories, fields.categoryId, t]);

  const payeeData = useMemo(() => {
    const names = payees.map((p) => p.name);
    return transferOptions.length === 0
      ? names
      : [
          { group: t("transactions.transfersGroup"), items: transferOptions.map((o) => o.label) },
          { group: t("transactions.payeesGroup"), items: names },
        ];
  }, [payees, transferOptions, t]);

  const changePayee = (value: string) => {
    const known = payees.find((p) => p.name.toLowerCase() === value.trim().toLowerCase());
    set({
      payee: value,
      ...(!categoryTouched && onBudget && { categoryId: known?.lastCategoryId ?? null }),
    });
  };

  const reset = () => {
    setFields((f) => ({ ...blank(), date: f.date, accountId: f.accountId }));
    setCategoryTouched(false);
    setErrors({});
    payeeRef.current?.focus();
  };

  const submit = () => {
    const next: Errors = {};
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fields.date)) next.date = t("transactions.errors.date");
    if (!account) next.account = t("transactions.errors.account");
    const isOutflow = fields.outflow.trim() !== "";
    const raw = isOutflow ? fields.outflow : fields.inflow;
    let amount = 0;
    if (raw.trim() === "") {
      next.amount = t("transactions.errors.amountRequired");
    } else {
      try {
        const parsed = parseMoney(raw, currency);
        if (parsed < 0) next.amount = t("transactions.errors.amountNegative");
        else amount = isOutflow ? -parsed : parsed;
      } catch {
        next.amount = t("transactions.errors.amountInvalid");
      }
    }
    setErrors(next);
    if (Object.keys(next).length > 0) return;

    props.onSubmit({
      accountId: fields.accountId,
      date: fields.date,
      amount: amount === 0 ? 0 : amount, // no "-0"
      payeeName: transferTarget ? null : fields.payee.trim() || null,
      transferAccountId: transferTarget?.id ?? null,
      categoryId: categoryAllowed ? fields.categoryId : null,
      memo: fields.memo.trim(),
      ...(mode === "new" && {
        repeat: frequencyOf(fields.preset, {
          interval: fields.customInterval,
          unit: fields.customUnit,
        }),
      }),
    });
    if (mode === "new") reset();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    if (mode === "edit") props.onCancel?.();
    else {
      reset();
      dateRef.current?.focus();
    }
  };

  const dateKeys = (event: KeyboardEvent<HTMLInputElement>) => {
    const step = event.key === "+" || event.key === "=" ? 1 : event.key === "-" ? -1 : 0;
    if (step !== 0 && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      set({ date: shiftDay(fields.date || todayIso(), step) });
    } else if (event.key === "t" || event.key === "T") {
      event.preventDefault();
      set({ date: todayIso() });
    }
  };

  const grow = (basis: number) => ({ flex: `1 1 ${basis}px`, minWidth: 0 });

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      onKeyDown={onKeyDown}
      aria-label={mode === "new" ? t("transactions.newEntry") : t("transactions.edit")}
    >
      <Flex wrap="wrap" gap="xs" align="flex-start">
        <TextInput
          ref={dateRef}
          type="date"
          aria-label={t("transactions.date")}
          label={t("transactions.date")}
          style={{ flex: "0 0 150px" }}
          data-autofocus={props.autoFocus || undefined}
          value={fields.date}
          error={errors.date}
          onChange={(e) => set({ date: e.currentTarget.value })}
          onKeyDown={dateKeys}
        />
        {props.showAccount && (
          <Select
            label={t("transactions.account")}
            style={grow(150)}
            allowDeselect={false}
            data={accounts.map((a) => ({ value: a.id, label: a.name }))}
            value={fields.accountId || null}
            error={errors.account}
            onChange={(value) => {
              const target = accounts.find((a) => a.id === value);
              set({
                accountId: value ?? "",
                ...(target && !target.onBudget && { categoryId: null }),
                // Picking the transfer's own target as the account dissolves the transfer entry.
                ...(transferTarget && transferTarget.id === value && { payee: "" }),
              });
            }}
          />
        )}
        <Autocomplete
          ref={payeeRef}
          label={t("transactions.payee")}
          style={grow(160)}
          data={payeeData}
          limit={10}
          autoComplete="off"
          value={fields.payee}
          onChange={changePayee}
        />
        <Select
          label={t("transactions.category")}
          style={grow(180)}
          searchable
          clearable
          autoSelectOnBlur
          nothingFoundMessage={t("transactions.emptyFiltered")}
          placeholder={
            categoryAllowed
              ? t("transactions.uncategorized")
              : onBudget
                ? t("transactions.noCategoryForTransfer")
                : t("transactions.noCategoryNeeded")
          }
          disabled={!categoryAllowed}
          data={categoryData}
          value={categoryAllowed ? fields.categoryId : null}
          onChange={(value) => {
            setCategoryTouched(true);
            set({ categoryId: value });
          }}
        />
        <TextInput
          label={t("transactions.memo")}
          style={grow(140)}
          autoComplete="off"
          value={fields.memo}
          onChange={(e) => set({ memo: e.currentTarget.value })}
        />
        <TextInput
          label={t("transactions.outflow")}
          style={{ flex: "1 1 110px", maxWidth: 150 }}
          inputMode="decimal"
          autoComplete="off"
          ta="right"
          styles={{ input: { textAlign: "right" } }}
          value={fields.outflow}
          error={errors.amount}
          onChange={(e) => {
            const value = e.currentTarget.value;
            set({ outflow: value, ...(value.trim() !== "" && { inflow: "" }) });
          }}
        />
        <TextInput
          label={t("transactions.inflow")}
          style={{ flex: "1 1 110px", maxWidth: 150 }}
          inputMode="decimal"
          autoComplete="off"
          styles={{ input: { textAlign: "right" } }}
          value={fields.inflow}
          onChange={(e) => {
            const value = e.currentTarget.value;
            set({ inflow: value, ...(value.trim() !== "" && { outflow: "" }) });
          }}
        />
        {mode === "new" && (
          <>
            <Select
              label={t("transactions.repeat")}
              style={{ flex: "0 1 170px", minWidth: 130 }}
              allowDeselect={false}
              data={PRESETS.map((p) => ({
                value: p,
                label:
                  p === "never"
                    ? t("transactions.repeatNever")
                    : p === "custom"
                      ? t("transactions.repeatCustom")
                      : frequencyLabel(frequencyOf(p, { interval: "1", unit: "month" })),
              }))}
              value={fields.preset}
              onChange={(value) => value && set({ preset: value as Preset })}
            />
            {fields.preset === "custom" && (
              <>
                <NumberInput
                  label={t("scheduled.every")}
                  style={{ flex: "0 0 80px" }}
                  min={1}
                  max={1000}
                  allowDecimal={false}
                  allowNegative={false}
                  value={fields.customInterval}
                  onChange={(value) => set({ customInterval: String(value) })}
                />
                <Select
                  label={t("scheduled.unit")}
                  style={{ flex: "0 0 110px" }}
                  allowDeselect={false}
                  data={CUSTOM_UNITS.map((u) => ({ value: u, label: t(`scheduled.units.${u}`) }))}
                  value={fields.customUnit}
                  onChange={(value) => value && set({ customUnit: value as CustomUnit })}
                />
              </>
            )}
          </>
        )}
        <Flex gap="xs" align="flex-end" style={{ alignSelf: "stretch" }}>
          <Button type="submit" style={{ alignSelf: "flex-end" }}>
            {mode === "new" ? t("transactions.add") : t("transactions.save")}
          </Button>
          {mode === "edit" && (
            <>
              <Button type="button" variant="default" onClick={props.onCancel}>
                {t("transactions.cancel")}
              </Button>
              {props.onDelete && (
                <Tooltip label={t("transactions.delete")}>
                  <ActionIcon
                    type="button"
                    size="lg"
                    variant="subtle"
                    color="red"
                    aria-label={t("transactions.delete")}
                    onClick={props.onDelete}
                  >
                    <IconTrash size={18} />
                  </ActionIcon>
                </Tooltip>
              )}
            </>
          )}
        </Flex>
      </Flex>
      {mode === "new" && fields.preset === "never" && fields.date > todayIso() && (
        <Text size="xs" c="blue" mt={6}>
          {t("transactions.futureHint", { date: calendarDate(fields.date) })}
        </Text>
      )}
      {mode === "new" && (
        <Text size="xs" c="dimmed" mt={6} visibleFrom="sm">
          {t("transactions.hint")}
        </Text>
      )}
    </form>
  );
}

/** Minor units as plain editable text in the currency's precision, without grouping. */
function plain(amount: number, currency: string) {
  const digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
    .maximumFractionDigits as number;
  return (amount / 10 ** digits).toFixed(digits).replace(".", decimalSeparator());
}

/** What the locale types as decimal separator; `parseMoney` reads it back. */
function decimalSeparator() {
  const lang = document.documentElement.lang || "de";
  return new Intl.NumberFormat(lang).format(1.1).includes(",") ? "," : ".";
}
