import { Button, Group, Modal, Stack, Text } from "@mantine/core";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { AmountInput } from "../amount-input.tsx";
import { useFormat } from "../i18n/format.ts";
import { plainAmount } from "./data.ts";

/** Assigns an amount to one category: the touch counterpart of the assigned field in the table. */
export function AssignDialog({
  category,
  assigned,
  currency,
  onSave,
  onClose,
}: {
  category: { id: string; name: string } | null;
  assigned: number;
  currency: string;
  onSave: (categoryId: string, amount: number) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Modal
      opened={category !== null}
      onClose={onClose}
      title={t("budgetScreen.assignTitle", { name: category?.name ?? "" })}
    >
      {category && (
        <AssignForm
          key={category.id}
          categoryId={category.id}
          assigned={assigned}
          currency={currency}
          onSave={onSave}
          onClose={onClose}
        />
      )}
    </Modal>
  );
}

function AssignForm({
  categoryId,
  assigned,
  currency,
  onSave,
  onClose,
}: {
  categoryId: string;
  assigned: number;
  currency: string;
  onSave: (categoryId: string, amount: number) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const format = useFormat();
  const [text, setText] = useState(plainAmount(assigned, currency, format.locale));
  const [invalid, setInvalid] = useState(false);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    let amount: number;
    try {
      amount = format.parseMoney(text, currency);
    } catch {
      setInvalid(true);
      return;
    }
    if (amount !== assigned) onSave(categoryId, amount);
    onClose();
  };

  return (
    <form onSubmit={submit}>
      <Stack gap="sm">
        <Text size="sm" c="dimmed">
          {t("budgetScreen.assignHint")}
        </Text>
        <AmountInput
          autoFocus
          data-autofocus
          currency={currency}
          label={t("budgetScreen.assigned")}
          error={invalid ? t("budgetScreen.invalidAmount") : undefined}
          value={text}
          onFocus={(e) => e.currentTarget.select()}
          onValueChange={(value) => {
            setInvalid(false);
            setText(value);
          }}
        />
        <Group justify="flex-end" gap="xs">
          <Button variant="default" onClick={onClose}>
            {t("budgetScreen.move.cancel")}
          </Button>
          <Button type="submit">{t("budgetScreen.assignSave")}</Button>
        </Group>
      </Stack>
    </form>
  );
}
