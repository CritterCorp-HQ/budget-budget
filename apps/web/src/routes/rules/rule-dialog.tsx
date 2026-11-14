import {
  Alert,
  Autocomplete,
  Button,
  Group,
  Modal,
  SegmentedControl,
  Select,
  Stack,
  TextInput,
} from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { plainAmount } from "../../budget-screen/data.ts";
import { useFormat } from "../../i18n/format.ts";
import {
  ApiError,
  type CategoryList,
  entryCategoriesQuery,
  type Payee,
  payeesQuery,
} from "../accounts/queries.ts";
import { type RuleRow, useRuleMutations } from "./queries.ts";

export const RULE_FIELDS = ["payee", "memo"] as const;
export const RULE_OPERATORS = ["contains", "equals", "starts_with"] as const;

/** Creates a rule, or edits `rule`. Mounted fresh per use (keyed by the caller), so state starts clean. */
export function RuleDialog({
  budgetId,
  currency,
  rule,
  onClose,
}: {
  budgetId: string;
  currency: string;
  rule?: RuleRow | undefined;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { parseMoney, locale } = useFormat();
  const mutations = useRuleMutations(budgetId);
  const categories: CategoryList | undefined = useQuery(entryCategoriesQuery(budgetId)).data;
  const payees: Payee[] | undefined = useQuery(payeesQuery(budgetId)).data?.payees;

  const [field, setField] = useState<(typeof RULE_FIELDS)[number]>(rule?.field ?? "payee");
  const [operator, setOperator] = useState<(typeof RULE_OPERATORS)[number]>(
    rule?.operator ?? "contains",
  );
  const [value, setValue] = useState(rule?.value ?? "");
  const [amount, setAmount] = useState(
    rule?.amount != null ? plainAmount(rule.amount, currency, locale) : "",
  );
  const [payee, setPayee] = useState(rule?.setPayeeName ?? "");
  const [categoryId, setCategoryId] = useState<string | null>(rule?.setCategoryId ?? null);
  const [errors, setErrors] = useState<{ value?: string; amount?: string; action?: string }>({});
  const [failed, setFailed] = useState(false);
  const pending = mutations.create.isPending || mutations.update.isPending;

  const payeeNames = useMemo(() => (payees ?? []).map((p) => p.name), [payees]);
  const categoryData = useMemo(() => {
    if (!categories) return [];
    return [
      { value: categories.income.id, label: t("transactions.readyToAssign") },
      ...categories.groups
        .map((group) => ({
          group: group.name,
          items: group.categories
            .filter((c) => !c.hidden || c.id === categoryId)
            .map((c) => ({ value: c.id, label: c.name })),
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
          ...(trimmedPayee === "" ? { setPayeeId: null } : { setPayeeName: trimmedPayee }),
          setCategoryId: categoryId,
        });
      } else {
        await mutations.create.mutateAsync({
          field,
          operator,
          value: trimmedValue,
          ...(parsedAmount !== null && { amount: parsedAmount }),
          ...(trimmedPayee !== "" && { setPayeeName: trimmedPayee }),
          ...(categoryId !== null && { setCategoryId: categoryId }),
        });
      }
      onClose();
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
      title={rule ? t("payeeRules.editTitle") : t("payeeRules.addTitle")}
      size="lg"
    >
      <form onSubmit={submit}>
        <Stack>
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
            data={RULE_OPERATORS.map((o) => ({ value: o, label: t(`payeeRules.operators.${o}`) }))}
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
          <TextInput
            label={t("payeeRules.amount")}
            description={t("payeeRules.amountHint")}
            inputMode="decimal"
            autoComplete="off"
            value={amount}
            error={errors.amount}
            onChange={(e) => setAmount(e.currentTarget.value)}
          />
          <Autocomplete
            label={t("payeeRules.setPayee")}
            description={t("payeeRules.setPayeeHint")}
            data={payeeNames}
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
          {failed && <Alert color="red">{t("payeeRules.failed")}</Alert>}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t("payeeRules.cancel")}
            </Button>
            <Button type="submit" loading={pending}>
              {t("payeeRules.save")}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
