import { Alert, Button, Group, Modal, Select, Stack, Switch, TextInput } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { AmountInput } from "../../amount-input.tsx";
import { useFormat } from "../../i18n/format.ts";
import { type Account, ApiError, useAccountMutations } from "./queries.ts";
import { todayIso } from "./transaction-form.tsx";

export const ACCOUNT_TYPES: Account["type"][] = [
  "checking",
  "savings",
  "credit_card",
  "cash",
  "loan",
  "investment",
  "other",
];
const trackingByDefault = (type: Account["type"]) => type === "loan" || type === "investment";

/** Creates an account (with starting balance), or edits name and type of `account`. */
export function AccountDialog({
  workspaceId,
  currency,
  account,
  opened,
  onClose,
}: {
  workspaceId: string;
  currency: string;
  account?: Account | undefined;
  opened: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { parseMoney } = useFormat();
  const navigate = useNavigate();
  const mutations = useAccountMutations(workspaceId);
  const [name, setName] = useState(account?.name ?? "");
  const [type, setType] = useState<Account["type"]>(account?.type ?? "checking");
  const [onBudget, setOnBudget] = useState(account?.onBudget ?? true);
  const [paymentCategory, setPaymentCategory] = useState(Boolean(account?.paymentCategoryId));
  const [balance, setBalance] = useState("");
  const [date, setDate] = useState(todayIso());
  const [error, setError] = useState<string | null>(null);
  const [missingName, setMissingName] = useState(false);
  const [balanceError, setBalanceError] = useState<string | null>(null);
  const pending = mutations.create.isPending || mutations.update.isPending;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      setMissingName(true);
      return;
    }
    setError(null);
    setBalanceError(null);
    try {
      if (account) {
        await mutations.update.mutateAsync({
          id: account.id,
          name: name.trim(),
          type,
          onBudget,
          ...(type === "credit_card"
            ? { paymentCategory }
            : account.paymentCategoryId
              ? { paymentCategory: false }
              : {}),
        });
        onClose();
        return;
      }
      let startingBalance: { amount: number; date: string } | undefined;
      if (balance.trim() !== "") {
        try {
          startingBalance = { amount: parseMoney(balance, currency), date };
        } catch {
          setBalanceError(t("accounts.form.balanceInvalid"));
          return;
        }
      }
      const created = await mutations.create.mutateAsync({
        name: name.trim(),
        type,
        onBudget,
        ...(startingBalance && { startingBalance }),
      });
      if (paymentCategory && type === "credit_card" && onBudget) {
        await mutations.update.mutateAsync({ id: created.id, paymentCategory: true });
      }
      onClose();
      await navigate({
        to: "/workspaces/$workspaceId/accounts/$accountId",
        params: { workspaceId, accountId: created.id },
      });
    } catch (e) {
      setError(
        e instanceof ApiError && e.code === "has_transactions"
          ? t("accounts.menu.onBudgetLocked")
          : e instanceof ApiError && e.code === "has_payment_category"
            ? t("accounts.form.paymentCategoryLocked")
            : account
              ? t("accounts.menu.failed")
              : t("accounts.form.failed"),
      );
    }
  };

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={account ? t("accounts.menu.edit") : t("accounts.form.title")}
    >
      <form onSubmit={submit}>
        <Stack gap="sm">
          <TextInput
            label={t("accounts.form.name")}
            placeholder={t("accounts.form.namePlaceholder")}
            withAsterisk
            aria-required
            error={missingName && t("accounts.form.nameRequired")}
            data-autofocus
            maxLength={100}
            value={name}
            onChange={(e) => {
              setName(e.currentTarget.value);
              setMissingName(false);
            }}
          />
          <Select
            label={t("accounts.form.type")}
            allowDeselect={false}
            data={ACCOUNT_TYPES.map((value) => ({ value, label: t(`accounts.types.${value}`) }))}
            value={type}
            onChange={(value) => {
              if (!value) return;
              const next = value as Account["type"];
              setType(next);
              if (!account) setOnBudget(!trackingByDefault(next));
            }}
          />
          <Switch
            label={t("accounts.form.onBudget")}
            description={t("accounts.form.onBudgetHint")}
            checked={onBudget}
            // An account with history can't change sides (the API refuses).
            disabled={Boolean(account)}
            onChange={(e) => setOnBudget(e.currentTarget.checked)}
          />
          {type === "credit_card" && onBudget && (
            <Switch
              label={t("accounts.form.paymentCategory")}
              description={t("accounts.form.paymentCategoryHint")}
              checked={paymentCategory}
              onChange={(e) => setPaymentCategory(e.currentTarget.checked)}
            />
          )}
          {!account && (
            <Group align="flex-start" grow>
              <AmountInput
                label={t("accounts.form.balance")}
                description={t("accounts.form.balanceHint")}
                currency={currency}
                error={balanceError}
                value={balance}
                onValueChange={setBalance}
              />
              <TextInput
                type="date"
                label={t("accounts.form.balanceDate")}
                value={date}
                onChange={(e) => setDate(e.currentTarget.value)}
              />
            </Group>
          )}
          {error && (
            <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
              {error}
            </Alert>
          )}
          <Group justify="flex-end">
            <Button variant="subtle" onClick={onClose}>
              {t("accounts.menu.cancel")}
            </Button>
            <Button type="submit" loading={pending}>
              {account ? t("accounts.menu.save") : t("accounts.form.submit")}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
