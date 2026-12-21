import { Alert, Button, Modal, Select, Stack, Text } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { FieldError } from "../amount-input.tsx";
import { notify } from "../notify.tsx";
import { accountsQuery } from "../routes/accounts/queries.ts";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import css from "./budget.module.css";

export interface DebtCategory {
  id: string;
  name: string;
  /** The tracking account it is linked to now. */
  debtAccountId: string | null;
}

type Result = { converted: number; adjusted: number } | { error: string };

/**
 * Links a category to a tracking account such as a loan (ADR 0020), or removes the link. Linked,
 * every transaction in the category is a transfer to the account; linking converts the existing
 * ones.
 */
export function DebtDialog({
  category,
  onSave,
  onClose,
}: {
  category: DebtCategory | null;
  onSave: (categoryId: string, accountId: string | null) => Promise<Result>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Modal
      opened={category !== null}
      onClose={onClose}
      title={t("debt.title", { name: category?.name ?? "" })}
    >
      {category && (
        <DebtForm key={category.id} category={category} onSave={onSave} onClose={onClose} />
      )}
    </Modal>
  );
}

function DebtForm({
  category,
  onSave,
  onClose,
}: {
  category: DebtCategory;
  onSave: (categoryId: string, accountId: string | null) => Promise<Result>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const accounts = useQuery(accountsQuery(workspaceId));
  const [accountId, setAccountId] = useState<string | null>(category.debtAccountId);
  const [error, setError] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [saving, setSaving] = useState(false);

  // Tracking accounts that are open and not used by another debt category.
  const options = (accounts.data?.accounts ?? [])
    .filter(
      (a) =>
        !a.onBudget &&
        !a.closedAt &&
        (a.debtCategoryId === null || a.debtCategoryId === category.id),
    )
    .map((a) => ({ value: a.id, label: a.name }));

  const save = async (next: string | null) => {
    setError(null);
    setSaving(true);
    const result = await onSave(category.id, next);
    setSaving(false);
    if ("error" in result) {
      setError(
        t([`debt.errors.${result.error}`, "debt.errors.generic"], { defaultValue: result.error }),
      );
      return;
    }
    notify({
      color: "success",
      message:
        next === null
          ? t("debt.unlinked", { name: category.name })
          : result.converted === 0
            ? t("debt.linkedPlain", { name: category.name })
            : t("debt.linked", { count: result.converted, name: category.name }),
    });
    onClose();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!accountId || accountId === category.debtAccountId) return setInvalid(true);
    void save(accountId);
  };

  return (
    <form onSubmit={submit}>
      <Stack gap="sm">
        <Text size="sm">{t("debt.body")}</Text>
        {accounts.isSuccess && options.length === 0 ? (
          <Alert icon={<IconAlertTriangle size={16} />} color="warning">
            {t("debt.noAccounts")}
          </Alert>
        ) : (
          <Select
            label={t("debt.account")}
            placeholder={t("debt.accountPlaceholder")}
            data-autofocus
            data={options}
            value={accountId}
            onChange={(v) => {
              setInvalid(false);
              setAccountId(v);
            }}
            error={
              invalid && (
                <FieldError
                  message={t(
                    category.debtAccountId ? "debt.chooseDifferent" : "debt.accountPlaceholder",
                  )}
                />
              )
            }
            allowDeselect={false}
            disabled={accounts.isPending}
          />
        )}
        {error && (
          <Alert icon={<IconAlertTriangle size={16} />} color="danger">
            {error}
          </Alert>
        )}
        <div className={css.footer}>
          {category.debtAccountId ? (
            <Button color="danger" loading={saving} onClick={() => void save(null)}>
              {t("debt.unlink")}
            </Button>
          ) : (
            <span />
          )}
          <div className={css.footerEnd}>
            <Button variant="subtle" onClick={onClose}>
              {t("budgetScreen.move.cancel")}
            </Button>
            <Button
              type="submit"
              loading={saving}
              disabled={accounts.isPending || options.length === 0}
            >
              {t("debt.link")}
            </Button>
          </div>
        </div>
      </Stack>
    </form>
  );
}
