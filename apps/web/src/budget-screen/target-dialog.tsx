import { addMonths, isMonthKey } from "@budget-budget/core";
import { Alert, Button, Group, Modal, NumberInput, Select, Stack, TextInput } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { AmountInput, FieldError } from "../amount-input.tsx";
import { useFormat } from "../i18n/format.ts";
import css from "./budget.module.css";
import { currentMonth, plainAmount } from "./data.ts";
import type { TargetInput, TargetView } from "./targets.ts";

type Type = TargetInput["type"];
type Unit = "weeks" | "months" | "years";
const TYPES: Type[] = ["balance", "balance_by_date", "set_aside", "refill"];
const UNITS: Unit[] = ["weeks", "months", "years"];
const REFILL_UNITS: Unit[] = ["weeks", "months", "years"];

/** The "Ziel" editor of a category: type, amount and the fields of the type. */
export function TargetDialog({
  category,
  target,
  currency,
  onSave,
  onRemove,
  onClose,
}: {
  category: { id: string; name: string } | null;
  target: TargetView | null;
  currency: string;
  onSave: (categoryId: string, input: TargetInput) => Promise<boolean>;
  onRemove: (categoryId: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Modal
      opened={category !== null}
      onClose={onClose}
      title={t("targets.title", { name: category?.name ?? "" })}
    >
      {category && (
        <TargetForm
          key={category.id}
          categoryId={category.id}
          target={target}
          currency={currency}
          onSave={onSave}
          onRemove={onRemove}
          onClose={onClose}
        />
      )}
    </Modal>
  );
}

function TargetForm({
  categoryId,
  target,
  currency,
  onSave,
  onRemove,
  onClose,
}: {
  categoryId: string;
  target: TargetView | null;
  currency: string;
  onSave: (categoryId: string, input: TargetInput) => Promise<boolean>;
  onRemove: (categoryId: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const format = useFormat();
  const today = new Date();
  const todayIso = `${currentMonth(today)}-${String(today.getDate()).padStart(2, "0")}`;

  const [type, setType] = useState<Type>(target?.type ?? "refill");
  const [amount, setAmount] = useState(
    target ? plainAmount(target.amount, currency, format.locale) : "",
  );
  const [month, setMonth] = useState(
    target?.type === "balance_by_date" ? target.month : addMonths(currentMonth(), 12),
  );
  const [unit, setUnit] = useState<Unit>(
    target?.type === "set_aside" || target?.type === "refill" ? target.unit : "months",
  );
  const [count, setCount] = useState<number | string>(
    target?.type === "set_aside" || target?.type === "refill" ? target.count : 1,
  );
  const [due, setDue] = useState(
    target?.type === "set_aside" || (target?.type === "refill" && target.unit === "weeks")
      ? target.due
      : todayIso,
  );
  const [periodStart, setPeriodStart] = useState(
    target?.type === "refill" && target.unit !== "weeks" ? target.due.slice(0, 7) : currentMonth(),
  );
  type Issue =
    | "budgetScreen.invalidAmount"
    | "targets.invalidDate"
    | "targets.invalidCount"
    | "budgetScreen.actionFailed";
  const [error, setError] = useState<Issue | null>(null);
  const [busy, setBusy] = useState(false);

  const build = (): TargetInput | Issue => {
    let minor: number;
    try {
      minor = format.parseMoney(amount, currency);
    } catch {
      return "budgetScreen.invalidAmount";
    }
    if (minor <= 0) return "budgetScreen.invalidAmount";
    const n = typeof count === "number" ? count : Number(count);
    const needsCount = type === "set_aside" || type === "refill";
    if (needsCount && !(Number.isInteger(n) && n >= 1)) return "targets.invalidCount";
    switch (type) {
      case "balance":
        return { type, amount: minor };
      case "balance_by_date":
        return isMonthKey(month) ? { type, amount: minor, month } : "targets.invalidDate";
      case "set_aside":
        return /^\d{4}-\d{2}-\d{2}$/.test(due)
          ? { type, amount: minor, unit, count: n, due }
          : "targets.invalidDate";
      case "refill":
        if (unit === "weeks") {
          return /^\d{4}-\d{2}-\d{2}$/.test(due)
            ? { type, amount: minor, unit: "weeks", count: n, due }
            : "targets.invalidDate";
        }
        return isMonthKey(periodStart)
          ? { type, amount: minor, unit, count: n, due: `${periodStart}-01` }
          : "targets.invalidDate";
    }
  };

  const run = async (action: () => Promise<boolean>) => {
    setBusy(true);
    const ok = await action();
    setBusy(false);
    if (ok) onClose();
    else setError("budgetScreen.actionFailed");
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const input = build();
    if (typeof input === "string") return setError(input);
    setError(null);
    void run(() => onSave(categoryId, input));
  };

  const periodFields = (units: readonly Unit[]) => (
    <Group gap="xs" align="flex-end" wrap="nowrap">
      <NumberInput
        label={t("targets.every")}
        min={1}
        max={520}
        allowDecimal={false}
        allowNegative={false}
        error={error === "targets.invalidCount" && <FieldError message={t(error)} />}
        value={count}
        onChange={setCount}
        w={90}
      />
      <Select
        aria-label={t("targets.unit")}
        allowDeselect={false}
        data={units.map((u) => ({ value: u, label: t(`targets.units.${u}`) }))}
        value={unit}
        onChange={(v) => v && setUnit(v as Unit)}
        disabled={units.length === 1}
        style={{ flex: 1 }}
      />
    </Group>
  );

  return (
    <form onSubmit={submit}>
      <Stack gap="sm">
        <Select
          label={t("targets.type")}
          allowDeselect={false}
          data={TYPES.map((v) => ({ value: v, label: t(`targets.types.${v}`) }))}
          value={type}
          onChange={(v) => {
            setError(null);
            if (v) setType(v as Type);
          }}
        />
        <AmountInput
          autoFocus
          currency={currency}
          label={t("targets.amount")}
          error={error === "budgetScreen.invalidAmount" ? t(error) : undefined}
          value={amount}
          onFocus={(e) => e.currentTarget.select()}
          onValueChange={setAmount}
        />
        {type === "balance_by_date" && (
          <TextInput
            type="month"
            label={t("targets.byMonth")}
            error={error === "targets.invalidDate" && <FieldError message={t(error)} />}
            value={month}
            onChange={(e) => setMonth(e.currentTarget.value as typeof month)}
          />
        )}
        {type === "set_aside" && (
          <>
            {periodFields(UNITS)}
            <TextInput
              type="date"
              label={t("targets.nextDue")}
              error={error === "targets.invalidDate" && <FieldError message={t(error)} />}
              value={due}
              onChange={(e) => setDue(e.currentTarget.value)}
            />
          </>
        )}
        {type === "refill" && (
          <>
            {periodFields(REFILL_UNITS)}
            {unit === "weeks" ? (
              <TextInput
                type="date"
                label={t("targets.refillDate")}
                error={error === "targets.invalidDate" && <FieldError message={t(error)} />}
                value={due}
                onChange={(e) => setDue(e.currentTarget.value)}
              />
            ) : (
              <TextInput
                type="month"
                label={t("targets.periodStart")}
                error={error === "targets.invalidDate" && <FieldError message={t(error)} />}
                value={periodStart}
                onChange={(e) => setPeriodStart(e.currentTarget.value)}
              />
            )}
          </>
        )}
        {error === "budgetScreen.actionFailed" && (
          <Alert icon={<IconAlertTriangle size={16} />} color="danger">
            {t(error)}
          </Alert>
        )}
        <div className={css.footer}>
          {target ? (
            <Button
              color="danger"
              disabled={busy}
              onClick={() => void run(() => onRemove(categoryId))}
            >
              {t("targets.remove")}
            </Button>
          ) : (
            <span />
          )}
          <div className={css.footerEnd}>
            <Button variant="subtle" onClick={onClose}>
              {t("categories.cancel")}
            </Button>
            <Button type="submit" loading={busy}>
              {t("targets.save")}
            </Button>
          </div>
        </div>
      </Stack>
    </form>
  );
}
