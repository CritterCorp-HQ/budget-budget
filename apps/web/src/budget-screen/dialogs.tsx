import { categoryLabel } from "@budget-budget/core";
import {
  Alert,
  Button,
  Group,
  Modal,
  SegmentedControl,
  Select,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { type FormEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AmountInput, FieldError } from "../amount-input.tsx";
import { useFormat } from "../i18n/format.ts";
import { type CategoryList, plainAmount, READY_TO_ASSIGN } from "./data.ts";

/** Single-line name field for adding and renaming in place: Enter saves, Escape or leaving cancels. */
export function InlineName({
  initial = "",
  label,
  onSubmit,
  onCancel,
}: {
  initial?: string;
  label: string;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    const name = value.trim();
    if (save && name !== "" && name !== initial) onSubmit(name);
    else onCancel();
  };
  return (
    <TextInput
      variant="quiet"
      size="xs"
      autoFocus
      aria-label={label}
      placeholder={label}
      maxLength={100}
      value={value}
      onChange={(e) => setValue(e.currentTarget.value)}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          finish(true);
        } else if (e.key === "Escape") finish(false);
      }}
    />
  );
}

/**
 * Always-open name field of the edit mode, for renaming many rows quickly: Enter saves and jumps
 * to the next name, leaving the field saves, Escape reverts.
 */
export function NameInput({
  value,
  label,
  onSubmit,
}: {
  value: string;
  label: string;
  onSubmit: (name: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const reverted = useRef(false);
  const commit = () => {
    const name = draft.trim();
    if (reverted.current || name === "" || name === value) {
      reverted.current = false;
      setDraft(value);
    } else onSubmit(name);
  };
  return (
    <TextInput
      variant="quiet"
      data-name-input
      size="xs"
      aria-label={label}
      maxLength={100}
      value={draft}
      onChange={(e) => setDraft(e.currentTarget.value)}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          reverted.current = true;
          e.currentTarget.blur();
        } else if (e.key === "Enter") {
          e.preventDefault();
          const inputs = [...document.querySelectorAll<HTMLInputElement>("input[data-name-input]")];
          const next = inputs[inputs.indexOf(e.currentTarget) + 1];
          if (next) next.focus();
          else e.currentTarget.blur();
        }
      }}
    />
  );
}

/** Select data: Ready to Assign (optional) followed by the categories, grouped. */
export function categoryOptions(
  list: CategoryList,
  readyLabel: string | null,
  exclude: string | null,
) {
  return [
    ...(readyLabel ? [{ value: READY_TO_ASSIGN, label: readyLabel }] : []),
    ...list.groups
      .map((group) => ({
        group: group.name,
        items: group.categories
          .filter((c) => c.id !== exclude)
          .map((c) => ({ value: c.id, label: categoryLabel(c) })),
      }))
      .filter((g) => g.items.length > 0),
  ];
}

/** Popover content for moving money from or to one category. */
export function MoveForm({
  categoryId,
  name,
  available,
  currency,
  list,
  busy,
  onSubmit,
  onClose,
}: {
  categoryId: string;
  name: string;
  available: number;
  currency: string;
  list: CategoryList;
  busy: boolean;
  onSubmit: (move: { from: string; to: string; amount: number }) => Promise<unknown>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const format = useFormat();
  // An overspent category needs money: default to moving money in.
  const [direction, setDirection] = useState<"away" | "here">(available < 0 ? "here" : "away");
  const [amount, setAmount] = useState(
    available === 0 ? "" : plainAmount(Math.abs(available), currency, format.locale),
  );
  const [other, setOther] = useState<string | null>(available < 0 ? READY_TO_ASSIGN : null);
  const [missing, setMissing] = useState(false);
  const [invalid, setInvalid] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setMissing(!other);
    let minor: number;
    try {
      minor = format.parseMoney(amount, currency);
    } catch {
      setInvalid(true);
      return;
    }
    if (minor <= 0 || !other) {
      setInvalid(minor <= 0);
      return;
    }
    try {
      await onSubmit(
        direction === "away"
          ? { from: categoryId, to: other, amount: minor }
          : { from: other, to: categoryId, amount: minor },
      );
      onClose();
    } catch {
      // The screen shows the error and reloads.
      onClose();
    }
  };

  return (
    <form onSubmit={submit} onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <Stack gap="xs" miw={240}>
        <Text fw={600} size="sm">
          {t("budgetScreen.move.title")}: {name}
        </Text>
        <SegmentedControl
          size="xs"
          fullWidth
          value={direction}
          onChange={(v) => setDirection(v as "away" | "here")}
          data={[
            { value: "away", label: t("budgetScreen.move.away") },
            { value: "here", label: t("budgetScreen.move.here") },
          ]}
        />
        <AmountInput
          size="xs"
          // Not `autoFocus`: React would focus it while the portal dropdown still sits at the
          // page origin and scroll there. The popover's focus trap focuses it without scrolling.
          data-autofocus
          currency={currency}
          label={t("budgetScreen.move.amount")}
          error={invalid ? t("budgetScreen.invalidAmount") : undefined}
          value={amount}
          onFocus={(e) => e.currentTarget.select()}
          onValueChange={(value) => {
            setInvalid(false);
            setAmount(value);
          }}
        />
        <Select
          size="xs"
          searchable
          allowDeselect={false}
          comboboxProps={{ withinPortal: false }}
          label={direction === "away" ? t("budgetScreen.move.to") : t("budgetScreen.move.from")}
          data={categoryOptions(list, t("budgetScreen.move.readyToAssign"), categoryId)}
          value={other}
          onChange={(v) => {
            setMissing(false);
            setOther(v);
          }}
          error={missing && <FieldError message={t("budgetScreen.move.choose")} />}
        />
        <Group justify="flex-end" gap="xs">
          <Button size="xs" variant="subtle" onClick={onClose}>
            {t("budgetScreen.move.cancel")}
          </Button>
          <Button size="xs" type="submit" loading={busy}>
            {t("budgetScreen.move.submit")}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

export function DeleteCategoryDialog({
  category,
  list,
  onDelete,
  onClose,
}: {
  category: { id: string; name: string } | null;
  list: CategoryList;
  /** Resolves to null on success or the server's error code. */
  onDelete: (categoryId: string, replacementId?: string) => Promise<string | null>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [replacement, setReplacement] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const close = () => {
    setReplacement(null);
    setError(null);
    onClose();
  };
  return (
    <Modal
      opened={category !== null}
      onClose={close}
      title={t("categories.deleteCategoryTitle", { name: category?.name ?? "" })}
    >
      <Stack>
        <Text size="sm">{t("categories.deleteCategoryBody")}</Text>
        <Select
          clearable
          searchable
          label={t("categories.replacement")}
          placeholder={t("categories.replacementPlaceholder")}
          data={categoryOptions(list, null, category?.id ?? null)}
          value={replacement}
          onChange={setReplacement}
        />
        {error && (
          <Alert icon={<IconAlertTriangle size={16} />} color="danger">
            {error === "replacement_required"
              ? t("categories.replacementRequired")
              : t("budgetScreen.actionFailed")}
          </Alert>
        )}
        <Group justify="flex-end">
          <Button variant="subtle" onClick={close}>
            {t("categories.cancel")}
          </Button>
          <Button
            color="danger"
            loading={busy}
            onClick={async () => {
              if (!category) return;
              setBusy(true);
              const result = await onDelete(category.id, replacement ?? undefined);
              setBusy(false);
              if (result === null) close();
              else setError(result);
            }}
          >
            {t("categories.deleteConfirm")}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

export function DeleteGroupDialog({
  group,
  onDelete,
  onClose,
}: {
  group: { id: string; name: string } | null;
  onDelete: (groupId: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Modal
      opened={group !== null}
      onClose={onClose}
      title={t("categories.deleteGroupTitle", { name: group?.name ?? "" })}
    >
      <Group justify="flex-end">
        <Button variant="subtle" onClick={onClose}>
          {t("categories.cancel")}
        </Button>
        <Button
          color="danger"
          onClick={() => {
            if (group) onDelete(group.id);
            onClose();
          }}
        >
          {t("categories.deleteConfirm")}
        </Button>
      </Group>
    </Modal>
  );
}
