import { categoryLabel } from "@budget-budget/core";
import {
  Alert,
  Autocomplete,
  Button,
  Checkbox,
  Group,
  Modal,
  SegmentedControl,
  Select,
  Stack,
  TextInput,
} from "@mantine/core";
import { IconAlertTriangle, IconInfoCircle } from "@tabler/icons-react";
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
import { ApplyPanel } from "./apply-panel.tsx";
import { type RuleRow, useRuleMutations } from "./queries.ts";

export const RULE_FIELDS = ["payee", "memo"] as const;
export const RULE_OPERATORS = ["contains", "equals", "starts_with"] as const;

/** Values the dialog starts with when a rule is created from a transaction. */
export interface RuleDraft {
  field: (typeof RULE_FIELDS)[number];
  operator: (typeof RULE_OPERATORS)[number];
  value: string;
  payee: string;
  categoryId: string | null;
  /** The transaction's amount: offered as an optional condition. */
  amount: number;
  /** Shown above the form, e.g. that the rule only affects future imports. */
  hint?: string | undefined;
}

/** Creates a rule, or edits `rule`. Mounted fresh per use (keyed by the caller), so state starts clean. */
export function RuleDialog({
  workspaceId,
  currency,
  rule,
  draft,
  onClose,
}: {
  workspaceId: string;
  currency: string;
  rule?: RuleRow | undefined;
  draft?: RuleDraft | undefined;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { parseMoney, locale, money } = useFormat();
  const mutations = useRuleMutations(workspaceId);
  const categories: CategoryList | undefined = useQuery(entryCategoriesQuery(workspaceId)).data;
  const payees: Payee[] | undefined = useQuery(payeesQuery(workspaceId)).data?.payees;
  const accounts = useQuery(accountsQuery(workspaceId, true)).data?.accounts;
  const transferLabel = (name: string) => t("transactions.transferOption", { account: name });

  const [field, setField] = useState<(typeof RULE_FIELDS)[number]>(
    rule?.field ?? draft?.field ?? "payee",
  );
  const [operator, setOperator] = useState<(typeof RULE_OPERATORS)[number]>(
    rule?.operator ?? draft?.operator ?? "contains",
  );
  const [value, setValue] = useState(rule?.value ?? draft?.value ?? "");
  const [amount, setAmount] = useState(
    rule?.amount != null ? plainAmount(rule.amount, currency, locale) : "",
  );
  const [payee, setPayee] = useState(
    rule?.setTransferAccountName
      ? transferLabel(rule.setTransferAccountName)
      : (rule?.setPayeeName ?? draft?.payee ?? ""),
  );
  const [categoryId, setCategoryId] = useState<string | null>(
    rule?.setCategoryId ?? draft?.categoryId ?? null,
  );
  const [errors, setErrors] = useState<{ value?: string; amount?: string; action?: string }>({});
  const [failed, setFailed] = useState(false);
  // Set once saved: the dialog then offers to apply the rule to existing transactions.
  const [savedId, setSavedId] = useState<string | null>(null);
  const pending = mutations.create.isPending || mutations.update.isPending;

  // Transfer targets are offered as "Umbuchung: <account>" next to the payees, like in the
  // transaction form; typing or picking exactly such an entry makes the action a transfer.
  const transferOptions = useMemo(
    () =>
      (accounts ?? [])
        .filter((a) => !a.closedAt || a.id === rule?.setTransferAccountId)
        .map((a) => ({
          id: a.id,
          label: t("transactions.transferOption", { account: a.name }),
        })),
    [accounts, rule?.setTransferAccountId, t],
  );
  const transferTarget = transferOptions.find((o) => o.label === payee.trim());
  const payeeData = useMemo(() => {
    const names = (payees ?? []).map((p) => p.name);
    return transferOptions.length === 0
      ? names
      : [
          {
            group: t("transactions.transfersGroup"),
            items: transferOptions.map((o) => o.label),
          },
          { group: t("transactions.payeesGroup"), items: names },
        ];
  }, [payees, transferOptions, t]);
  const categoryData = useMemo(() => {
    if (!categories) return [];
    return [
      { value: categories.income.id, label: t("transactions.readyToAssign") },
      ...categories.groups
        .map((group) => ({
          group: group.name,
          items: group.categories
            .filter((c) => !c.hidden || c.id === categoryId)
            .map((c) => ({ value: c.id, label: categoryLabel(c) })),
        }))
        .filter((group) => group.items.length > 0),
    ];
  }, [categories, categoryId, t]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const next: typeof errors = {};
    const trimmedValue = value.trim();
    const trimmedPayee = payee.trim();
    if (trimmedValue === "") next.value = t("payeeRules.errors.valueRequired");
    let parsedAmount: number | null = null;
    if (amount.trim() !== "") {
      try {
        parsedAmount = parseMoney(amount, currency);
      } catch {
        next.amount = t("payeeRules.errors.amountInvalid");
      }
    }
    if (trimmedPayee === "" && categoryId === null) next.action = t("payeeRules.errors.noAction");
    setErrors(next);
    setFailed(false);
    if (Object.keys(next).length > 0) return;
    try {
      if (rule) {
        await mutations.update.mutateAsync({
          id: rule.id,
          field,
          operator,
          value: trimmedValue,
          amount: parsedAmount,
          ...(transferTarget
            ? { setTransferAccountId: transferTarget.id }
            : trimmedPayee === ""
              ? { setPayeeId: null, setTransferAccountId: null }
              : { setPayeeName: trimmedPayee }),
          setCategoryId: categoryId,
        });
        setSavedId(rule.id);
      } else {
        const created = await mutations.create.mutateAsync({
          field,
          operator,
          value: trimmedValue,
          ...(parsedAmount !== null && { amount: parsedAmount }),
          ...(transferTarget
            ? { setTransferAccountId: transferTarget.id }
            : trimmedPayee !== "" && { setPayeeName: trimmedPayee }),
          ...(categoryId !== null && { setCategoryId: categoryId }),
        });
        setSavedId(created.id);
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === "no_action") {
        setErrors({ action: t("payeeRules.errors.noAction") });
      } else {
        setFailed(true);
      }
    }
  };

  return (
    <Modal
      opened
      onClose={onClose}
      title={
        savedId
          ? t("payeeRules.saved")
          : rule
            ? t("payeeRules.editTitle")
            : t("payeeRules.addTitle")
      }
      size="lg"
    >
      {savedId ? (
        <ApplyPanel
          workspaceId={workspaceId}
          currency={currency}
          ruleId={savedId}
          onClose={onClose}
        />
      ) : (
        <form onSubmit={submit}>
          <Stack>
            {draft?.hint && (
              <Alert icon={<IconInfoCircle size={18} />} color="info">
                {draft.hint}
              </Alert>
            )}
            <Select
              label={t("payeeRules.conditionField")}
              allowDeselect={false}
              data={RULE_FIELDS.map((f) => ({ value: f, label: t(`payeeRules.fields.${f}`) }))}
              value={field}
              onChange={(v) => v && setField(v as typeof field)}
            />
            <SegmentedControl
              fullWidth
              aria-label={t("payeeRules.conditionOperator")}
              data={RULE_OPERATORS.map((o) => ({
                value: o,
                label: t(`payeeRules.operators.${o}`),
              }))}
              value={operator}
              onChange={(v) => setOperator(v as typeof operator)}
            />
            <TextInput
              label={t("payeeRules.value")}
              description={t("payeeRules.valueHint")}
              autoComplete="off"
              data-autofocus
              value={value}
              error={errors.value}
              maxLength={200}
              onChange={(e) => setValue(e.currentTarget.value)}
            />
            <AmountInput
              label={t("payeeRules.amount")}
              description={t("payeeRules.amountHint")}
              currency={currency}
              value={amount}
              error={errors.amount}
              onValueChange={setAmount}
            />
            {draft && (
              <Checkbox
                label={t("payeeRules.useAmount", { amount: money(draft.amount, currency) })}
                checked={
                  amount.trim() !== "" && amount === plainAmount(draft.amount, currency, locale)
                }
                onChange={(e) =>
                  setAmount(
                    e.currentTarget.checked ? plainAmount(draft.amount, currency, locale) : "",
                  )
                }
              />
            )}
            <Autocomplete
              label={t("payeeRules.setPayee")}
              description={t("payeeRules.setPayeeHint")}
              data={payeeData}
              limit={8}
              autoComplete="off"
              value={payee}
              error={errors.action}
              onChange={setPayee}
            />
            <Select
              label={t("payeeRules.setCategory")}
              searchable
              clearable
              nothingFoundMessage={t("payeeRules.nothingFound")}
              data={categoryData}
              value={categoryId}
              onChange={setCategoryId}
            />
            {failed && (
              <Alert icon={<IconAlertTriangle size={18} />} color="danger">
                {t("payeeRules.failed")}
              </Alert>
            )}
            <Group justify="flex-end">
              <Button variant="subtle" onClick={onClose}>
                {t("payeeRules.cancel")}
              </Button>
              <Button type="submit" loading={pending}>
                {t("payeeRules.save")}
              </Button>
            </Group>
          </Stack>
        </form>
      )}
    </Modal>
  );
}
