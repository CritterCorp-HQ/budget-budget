/**
 * The transaction entry form: one row of fields used both for new entries (top of the register)
 * and for editing an existing transaction in place. Keyboard-first: Enter saves, Tab walks the
 * fields, Escape clears (or cancels an edit), +/− move the date.
 */

import { categoryLabel, transferCategoryAllowed } from "@budget-budget/core";
import {
  ActionIcon,
  Autocomplete,
  Box,
  Button,
  Flex,
  NumberInput,
  Select,
  Text,
  TextInput,
  Tooltip,
} from "@mantine/core";
import { IconAlertTriangle, IconArrowsSplit, IconInfoCircle, IconTrash } from "@tabler/icons-react";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AmountInput } from "../../amount-input.tsx";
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
import { TagField } from "../tags/tag-ui.tsx";
import styles from "./accounts.module.css";
import { plain } from "./plain-amount.ts";
import type { Account, CategoryList, Payee, TransactionInput, TransactionRow } from "./queries.ts";
import {
  draftsFromInput,
  draftsFromRow,
  evaluateSplit,
  type SplitDraft,
  SplitEditor,
  startDrafts,
} from "./split-editor.tsx";

export const todayIso = () => {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id) => b.includes(id));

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
  /** The lines of a split (ADR 0014) while the category field is replaced by the editor. */
  splits: SplitDraft[] | null;
  memo: string;
  /** Tag ids, saved through their own endpoint. */
  tagIds: string[];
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
    splits: null,
    memo: "",
    tagIds: [],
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
    splits: row.splits.length > 0 ? draftsFromRow(row, currency) : null,
    memo: row.memo,
    tagIds: row.tags.map((tag) => tag.id),
    outflow: row.amount < 0 ? plain(-row.amount, currency) : "",
    inflow: row.amount >= 0 ? plain(row.amount, currency) : "",
    preset: "never",
    customInterval: "1",
    customUnit: "month",
  });

  const [fields, setFields] = useState<Fields>(() => (initial ? fromRow(initial) : blank()));
  const [showSplitErrors, setShowSplitErrors] = useState(false);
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
      splits: input.splits?.length ? draftsFromInput(input.splits, currency) : null,
      memo: input.memo,
      tagIds: input.tagIds ?? [],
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

  // A split (ADR 0014) needs an on-budget account and no transfer; schedules don't take splits.
  const isOutflow = fields.outflow.trim() !== "";
  const direction = isOutflow ? -1 : 1;
  const total = (() => {
    const text = isOutflow ? fields.outflow : fields.inflow;
    if (text.trim() === "") return null;
    try {
      const parsed = parseMoney(text, currency);
      return parsed < 0 ? null : direction * parsed;
    } catch {
      return null;
    }
  })();
  const scheduleBlocked = mode === "new" && (fields.preset !== "never" || fields.date > todayIso());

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

  // Debt categories (ADR 0020): a transfer to a loan account is always in its category, and the
  // category is a transfer to the loan.
  const debtCategories = useMemo(
    () => categories?.groups.flatMap((g) => g.categories).filter((c) => c.debtAccountId) ?? [],
    [categories],
  );
  const lockedDebt =
    transferTarget && onBudget
      ? debtCategories.find((c) => c.debtAccountId === transferTarget.id)
      : undefined;

  const splitActive = fields.splits !== null && categoryAllowed && !lockedDebt;
  const splitState = splitActive
    ? evaluateSplit(fields.splits ?? [], total, direction, (text) => parseMoney(text, currency))
    : null;
  const canSave = !splitActive || (splitState?.problem === null && !scheduleBlocked);

  const categoryData = useMemo(() => {
    if (!categories) return [];
    const keep = lockedDebt?.id ?? fields.categoryId;
    return [
      { value: categories.income.id, label: t("transactions.readyToAssign") },
      ...categories.groups
        .filter((group) => !group.hidden)
        .map((group) => ({
          group: group.name,
          items: group.categories
            .filter((c) => !c.hidden || c.id === keep)
            .map((c) => ({ value: c.id, label: categoryLabel(c) })),
        }))
        .filter((group) => group.items.length > 0),
    ];
  }, [categories, fields.categoryId, lockedDebt?.id, t]);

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
    const target = transferOptions.find((o) => o.label === value)?.account;
    const targetDebt =
      target && onBudget ? debtCategories.find((c) => c.debtAccountId === target.id) : undefined;
    const remembered = debtCategories.some((c) => c.id === known?.lastCategoryId)
      ? null
      : (known?.lastCategoryId ?? null);
    if (targetDebt) set({ payee: value, categoryId: targetDebt.id });
    // A debt category needs its transfer: leaving the transfer leaves the category.
    else if (debtCategories.some((c) => c.id === fields.categoryId)) {
      set({ payee: value, categoryId: null });
    } else {
      set({ payee: value, ...(!categoryTouched && onBudget && { categoryId: remembered }) });
    }
  };

  const reset = () => {
    setFields((f) => ({ ...blank(), date: f.date, accountId: f.accountId }));
    setCategoryTouched(false);
    setShowSplitErrors(false);
    setErrors({});
    payeeRef.current?.focus();
  };

  const submit = () => {
    const next: Errors = {};
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fields.date)) next.date = t("transactions.errors.date");
    if (!account) next.account = t("transactions.errors.account");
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
    setShowSplitErrors(!canSave);
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    if (!canSave) return;

    props.onSubmit({
      accountId: fields.accountId,
      date: fields.date,
      amount: amount === 0 ? 0 : amount, // no "-0"
      payeeName: transferTarget ? null : fields.payee.trim() || null,
      transferAccountId: transferTarget?.id ?? null,
      categoryId: lockedDebt
        ? lockedDebt.id
        : categoryAllowed && !splitActive
          ? fields.categoryId
          : null,
      // A split sends its lines; an edit that dissolves one sends null (ADR 0014).
      ...(splitState
        ? { splits: splitState.lines }
        : mode === "edit" && initial && initial.splits.length > 0
          ? { splits: null }
          : {}),
      memo: fields.memo.trim(),
      // Tags have their own endpoint: an edit sends them only when they changed.
      ...(mode === "new"
        ? fields.tagIds.length > 0 && { tagIds: fields.tagIds }
        : !sameIds(fields.tagIds, initial?.tags.map((tag) => tag.id) ?? []) && {
            tagIds: fields.tagIds,
          }),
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
      <Flex direction="column" gap="xs">
        <Flex className={styles.fields} wrap="wrap" gap="xs" align="flex-start">
          <TextInput
            variant={mode === "edit" ? "quiet" : "default"}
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
              variant={mode === "edit" ? "quiet" : "default"}
              label={t("transactions.account")}
              style={grow(180)}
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
          <AmountInput
            variant={mode === "edit" ? "quiet" : "default"}
            label={t("transactions.outflow")}
            style={{ flex: "1 1 110px" }}
            ta="right"
            styles={{ input: { textAlign: "right" } }}
            currency={currency}
            value={fields.outflow}
            error={errors.amount}
            onValueChange={(value) =>
              set({ outflow: value, ...(value.trim() !== "" && { inflow: "" }) })
            }
          />
          <AmountInput
            variant={mode === "edit" ? "quiet" : "default"}
            label={t("transactions.inflow")}
            style={{ flex: "1 1 110px" }}
            styles={{ input: { textAlign: "right" } }}
            currency={currency}
            value={fields.inflow}
            onValueChange={(value) =>
              set({ inflow: value, ...(value.trim() !== "" && { outflow: "" }) })
            }
          />
        </Flex>
        <Flex className={styles.fields} wrap="wrap" gap="xs" align="flex-start">
          <Autocomplete
            variant={mode === "edit" ? "quiet" : "default"}
            ref={payeeRef}
            label={t("transactions.payee")}
            style={grow(200)}
            data={payeeData}
            limit={10}
            autoComplete="off"
            value={fields.payee}
            onChange={changePayee}
          />
          {splitActive ? (
            <Flex className={styles.category} gap={4} align="flex-end" style={grow(310)}>
              <TextInput
                variant={mode === "edit" ? "quiet" : "default"}
                label={t("transactions.category")}
                style={{ flex: "1 1 auto", minWidth: 0 }}
                readOnly
                value={t("splits.label", { count: fields.splits?.length ?? 0 })}
              />
              <Button type="button" variant="subtle" onClick={() => set({ splits: null })}>
                {t("splits.undo")}
              </Button>
            </Flex>
          ) : (
            <Flex className={styles.category} gap={4} align="flex-end" style={grow(310)}>
              <Select
                variant={mode === "edit" ? "quiet" : "default"}
                label={t("transactions.category")}
                style={{ flex: "1 1 auto", minWidth: 0 }}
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
                disabled={!categoryAllowed || Boolean(lockedDebt)}
                {...(lockedDebt && {
                  description: t("debt.locked", { category: categoryLabel(lockedDebt) }),
                })}
                data={categoryData}
                value={lockedDebt ? lockedDebt.id : categoryAllowed ? fields.categoryId : null}
                onChange={(value) => {
                  setCategoryTouched(true);
                  // The debt category is a transfer to its loan account.
                  const debt = debtCategories.find((c) => c.id === value);
                  const option = transferOptions.find((o) => o.account.id === debt?.debtAccountId);
                  set({ categoryId: value, ...(option && { payee: option.label }) });
                }}
              />
              {categoryAllowed && !scheduleBlocked && !lockedDebt && (
                <Tooltip label={t("splits.hint")}>
                  <Button
                    type="button"
                    variant="subtle"
                    leftSection={<IconArrowsSplit size={16} />}
                    onClick={() => set({ splits: startDrafts(fields.categoryId) })}
                  >
                    {t("splits.action")}
                  </Button>
                </Tooltip>
              )}
            </Flex>
          )}
          <TextInput
            variant={mode === "edit" ? "quiet" : "default"}
            label={t("transactions.memo")}
            style={grow(200)}
            autoComplete="off"
            value={fields.memo}
            onChange={(e) => set({ memo: e.currentTarget.value })}
          />
          <TagField
            style={grow(200)}
            value={fields.tagIds}
            onChange={(tagIds) => set({ tagIds })}
            // Schedules (future date, repetition) don't carry tags.
            disabled={scheduleBlocked}
            {...(scheduleBlocked && { description: t("tags.noSchedule") })}
          />
        </Flex>
        <Flex wrap="wrap" gap="xs" align="flex-start">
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
          <Flex wrap="wrap" gap="xs" align="flex-end" style={{ alignSelf: "stretch" }}>
            <Button type="submit" style={{ alignSelf: "flex-end" }}>
              {mode === "new" ? t("transactions.add") : t("transactions.save")}
            </Button>
            {mode === "edit" && (
              <>
                <Button type="button" variant="subtle" onClick={props.onCancel}>
                  {t("transactions.cancel")}
                </Button>
                {props.onDelete && (
                  <Tooltip label={t("transactions.delete")}>
                    <ActionIcon
                      type="button"
                      size="lg"
                      variant="subtle"
                      color="danger"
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
      </Flex>
      {splitActive && fields.splits && (
        <Box mt="xs">
          <SplitEditor
            showErrors={showSplitErrors}
            drafts={fields.splits}
            onChange={(splits) => set({ splits })}
            total={total}
            direction={direction}
            currency={currency}
            categoryData={categoryData}
          />
          {scheduleBlocked && (
            <Text size="xs" mt={6}>
              <IconAlertTriangle size={15} color="var(--mantine-color-danger-6)" />{" "}
              {t("splits.noSchedule")}
            </Text>
          )}
        </Box>
      )}
      {mode === "new" && fields.preset === "never" && fields.date > todayIso() && (
        <Text size="xs" mt={6}>
          <IconInfoCircle size={14} />{" "}
          {t("transactions.futureHint", { date: calendarDate(fields.date) })}
        </Text>
      )}
    </form>
  );
}
