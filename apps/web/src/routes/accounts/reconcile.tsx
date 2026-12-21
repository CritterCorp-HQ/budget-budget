/** Reconciling an account (docs/domain/data-model.md#accounts) and the unlock prompt for reconciled rows. */

import { Button, Group, Modal, Stack, Text } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { AmountInput } from "../../amount-input.tsx";
import { api } from "../../api.ts";
import { plainAmount } from "../../budget-screen/data.ts";
import { useFormat } from "../../i18n/format.ts";
import { type Account, ApiError } from "./queries.ts";

/** Reconciles the account; everything (balances, registers, budget) may change, so refetch all. */
function useReconcile(workspaceId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      accountId: string;
      balance: number;
      adjust: boolean;
      memo: string;
    }) => {
      const res = await api.workspaces[":workspaceId"].accounts[":accountId"].reconcile.$post({
        param: { workspaceId, accountId: input.accountId },
        json: { balance: input.balance, adjust: input.adjust, memo: input.memo },
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new ApiError(res.status, body.error);
      }
      return res.json();
    },
    onSettled: () => client.invalidateQueries({ queryKey: ["workspaces", workspaceId] }),
  });
}

/** "Abgleichen": confirm the cleared balance, or enter the real one and book the difference. */
export function ReconcileDialog({
  workspaceId,
  account,
  currency,
  onClose,
}: {
  workspaceId: string;
  account: Account;
  currency: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const format = useFormat();
  const { money } = format;
  const reconcile = useReconcile(workspaceId);
  // The bank shows its pending entries in the balance; they are imported as uncleared.
  const shown = account.clearedBalance + account.pendingBalance;
  const [step, setStep] = useState<"confirm" | "amount">("confirm");
  // A synced account's bank balance is the likely answer: preselect it.
  const [text, setText] = useState(
    plainAmount(
      account.bank ? account.bank.balance + account.pendingBalance : shown,
      currency,
      format.locale,
    ),
  );
  const [error, setError] = useState<string | null>(null);

  let entered: number | null = null;
  try {
    entered = format.parseMoney(text, currency);
  } catch {
    entered = null;
  }
  const difference = entered === null ? null : entered - shown;

  const run = (balance: number, adjust: boolean) => {
    setError(null);
    reconcile.mutate(
      { accountId: account.id, balance, adjust, memo: t("reconcile.memo") },
      {
        onSuccess: onClose,
        onError: (e) =>
          setError(
            e instanceof ApiError && e.code === "balance_mismatch"
              ? t("reconcile.changed")
              : t("reconcile.failed"),
          ),
      },
    );
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (entered !== null && difference === 0) run(entered, false);
  };

  return (
    <Modal opened onClose={onClose} title={t("reconcile.title")}>
      {step === "confirm" ? (
        <Stack gap="sm">
          <Text>{t("reconcile.question", { balance: money(shown, currency) })}</Text>
          {account.bank && (
            <Text size="sm" c="dimmed">
              {t("reconcile.bankHint", {
                balance: money(account.bank.balance, currency),
                at: account.bank.balanceAt ? format.dateTime(account.bank.balanceAt) : "–",
              })}
            </Text>
          )}
          <Text size="xs" c="dimmed">
            {t("reconcile.unclearedHint")}
          </Text>
          {error && (
            <Text size="sm">
              <IconAlertTriangle size={15} color="var(--mantine-color-danger-6)" /> {error}
            </Text>
          )}
          <Group justify="flex-end">
            <Button variant="subtle" onClick={() => setStep("amount")}>
              {t("reconcile.no")}
            </Button>
            <Button loading={reconcile.isPending} onClick={() => run(shown, false)}>
              {t("reconcile.yes")}
            </Button>
          </Group>
        </Stack>
      ) : (
        <form onSubmit={submit}>
          <Stack gap="sm">
            <AmountInput
              data-autofocus
              label={t("reconcile.actualBalance")}
              currency={currency}
              value={text}
              error={entered === null ? t("reconcile.invalidAmount") : undefined}
              onValueChange={setText}
            />
            {difference !== null && (
              <Text size="sm">
                {difference === 0
                  ? t("reconcile.noDifference")
                  : t("reconcile.difference", { amount: money(difference, currency) })}
              </Text>
            )}
            {difference !== null && difference !== 0 && (
              <Text size="xs" c="dimmed">
                {t("reconcile.differenceHint")}
              </Text>
            )}
            {error && (
              <Text size="sm">
                <IconAlertTriangle size={15} color="var(--mantine-color-danger-6)" /> {error}
              </Text>
            )}
            <Group justify="space-between">
              <Button variant="subtle" onClick={() => setStep("confirm")}>
                {t("reconcile.back")}
              </Button>
              <Group>
                <Button variant="subtle" onClick={onClose}>
                  {t("reconcile.cancel")}
                </Button>
                {difference !== null && difference !== 0 ? (
                  <Button
                    loading={reconcile.isPending}
                    onClick={() => entered !== null && run(entered, true)}
                  >
                    {t("reconcile.adjustAndRun", { amount: money(difference, currency) })}
                  </Button>
                ) : (
                  <Button type="submit" loading={reconcile.isPending}>
                    {t("reconcile.run")}
                  </Button>
                )}
              </Group>
            </Group>
          </Stack>
        </form>
      )}
    </Modal>
  );
}

/** "This transaction is reconciled. Change it anyway?" */
export function UnlockReconciled({
  kind,
  onConfirm,
  onCancel,
}: {
  kind: "edit" | "delete";
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Modal opened onClose={onCancel} title={t("reconcile.unlockTitle")}>
      <Stack gap="sm">
        <Text>{kind === "edit" ? t("reconcile.unlockBody") : t("reconcile.unlockDeleteBody")}</Text>
        <Group justify="flex-end">
          <Button variant="subtle" onClick={onCancel}>
            {t("reconcile.cancel")}
          </Button>
          <Button color="danger" onClick={onConfirm}>
            {kind === "edit" ? t("reconcile.unlockYes") : t("reconcile.unlockDeleteYes")}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
