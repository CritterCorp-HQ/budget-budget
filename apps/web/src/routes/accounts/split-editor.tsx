/**
 * The split editor of the transaction form (ADR 0014): one payment, several categories. Replaces
 * the category field with a list of lines (category, memo, amount) and shows what is still to be
 * distributed; the form saves only once nothing is left.
 *
 * Line amounts are typed in the direction of the transaction (an outflow of 50 € is split into
 * positive amounts), a line with the opposite sign is a refund within the purchase.
 */
import { MIN_SPLIT_LINES, splitRemainder } from "@budget-budget/core";
import {
  ActionIcon,
  Button,
  type ComboboxData,
  Group,
  Select,
  Text,
  TextInput,
} from "@mantine/core";
import { IconAlertTriangle, IconCircleCheckFilled, IconPlus, IconTrash } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { AmountInput } from "../../amount-input.tsx";
import { useFormat } from "../../i18n/format.ts";
import styles from "./accounts.module.css";
import { plain } from "./plain-amount.ts";
import type { TransactionRow } from "./queries.ts";

export interface SplitDraft {
  key: string;
  categoryId: string | null;
  memo: string;
  /** As typed, in the direction of the transaction. */
  amount: string;
}

export type SplitLineInput = { amount: number; categoryId: string | null; memo: string };

export const newDraft = (extra: Partial<SplitDraft> = {}): SplitDraft => ({
  key: crypto.randomUUID(),
  categoryId: null,
  memo: "",
  amount: "",
  ...extra,
});

/** Two empty lines, the first taking over the category picked so far. */
export const startDrafts = (categoryId: string | null): SplitDraft[] => [
  newDraft({ categoryId }),
  newDraft(),
];

/** `direction` is -1 for an outflow, 1 for an inflow. */
export function draftsFromLines(
  lines: readonly { amount: number; categoryId: string | null; memo: string }[],
  direction: 1 | -1,
  currency: string,
): SplitDraft[] {
  return lines.map((line) =>
    newDraft({
      categoryId: line.categoryId,
      memo: line.memo,
      amount: plain(line.amount * direction, currency),
    }),
  );
}

export const draftsFromRow = (row: TransactionRow, currency: string) =>
  draftsFromLines(row.splits, row.amount < 0 ? -1 : 1, currency);

export const draftsFromInput = (lines: readonly SplitLineInput[], currency: string) =>
  draftsFromLines(lines, lines.reduce((sum, l) => sum + l.amount, 0) < 0 ? -1 : 1, currency);

export interface SplitState {
  lines: SplitLineInput[];
  /** Signed minor units still to distribute; null while the total is unknown. */
  remainder: number | null;
  /** Why the split can't be saved yet; null = ready. */
  problem: "total" | "amount" | "lines" | "remainder" | null;
}

/** Pure: what the typed lines add up to against the transaction's total. */
export function evaluateSplit(
  drafts: readonly SplitDraft[],
  total: number | null,
  direction: 1 | -1,
  parse: (text: string) => number,
): SplitState {
  let invalid = false;
  const lines = drafts.map((draft): SplitLineInput => {
    let amount = 0;
    if (draft.amount.trim() !== "") {
      try {
        amount = parse(draft.amount) * direction;
      } catch {
        invalid = true;
      }
    } else invalid = true;
    return {
      amount: amount === 0 ? 0 : amount, // no "-0"
      categoryId: draft.categoryId,
      memo: draft.memo.trim(),
    };
  });
  const remainder = total === null ? null : splitRemainder(total, lines);
  const problem =
    total === null
      ? "total"
      : invalid
        ? "amount"
        : lines.length < MIN_SPLIT_LINES
          ? "lines"
          : remainder !== 0
            ? "remainder"
            : null;
  return { lines, remainder, problem };
}

export function SplitEditor({
  drafts,
  onChange,
  total,
  direction,
  currency,
  showErrors = false,
  categoryData,
}: {
  drafts: SplitDraft[];
  onChange: (drafts: SplitDraft[]) => void;
  total: number | null;
  direction: 1 | -1;
  currency: string;
  showErrors?: boolean;
  categoryData: ComboboxData;
}) {
  const { t } = useTranslation();
  const { money, parseMoney } = useFormat();
  const state = evaluateSplit(drafts, total, direction, (text) => parseMoney(text, currency));

  const amountError = (text: string) => {
    if (!showErrors) return;
    if (!text.trim()) return t("transactions.errors.amountRequired");
    try {
      parseMoney(text, currency);
    } catch {
      return t("transactions.errors.amountInvalid");
    }
  };

  const change = (key: string, patch: Partial<SplitDraft>) =>
    onChange(drafts.map((d) => (d.key === key ? { ...d, ...patch } : d)));
  const assignRest = () => {
    const last = state.lines.at(-1);
    const target = drafts.at(-1);
    if (!last || !target || state.remainder === null) return;
    // A blank amount counts as 0 in the lines, so adding the remainder fills it up exactly.
    change(target.key, { amount: plain((last.amount + state.remainder) * direction, currency) });
  };

  // What is left, in the direction of the transaction: positive = still to distribute.
  const left = state.remainder === null ? null : state.remainder * direction;

  return (
    <fieldset aria-label={t("splits.title")} className={styles.lines}>
      {drafts.map((draft, index) => (
        <div className={styles.line} key={draft.key}>
          <Select
            aria-label={t("splits.category", { n: index + 1 })}
            searchable
            clearable
            autoSelectOnBlur
            nothingFoundMessage={t("transactions.emptyFiltered")}
            placeholder={t("transactions.uncategorized")}
            data={categoryData}
            value={draft.categoryId}
            onChange={(value) => change(draft.key, { categoryId: value })}
          />
          <TextInput
            aria-label={t("splits.memo", { n: index + 1 })}
            placeholder={t("transactions.memo")}
            autoComplete="off"
            value={draft.memo}
            onChange={(e) => change(draft.key, { memo: e.currentTarget.value })}
          />
          <AmountInput
            aria-label={t("splits.amount", { n: index + 1 })}
            placeholder="0,00"
            styles={{ input: { textAlign: "right" } }}
            currency={currency}
            error={amountError(draft.amount)}
            value={draft.amount}
            onValueChange={(amount) => change(draft.key, { amount })}
          />
          <ActionIcon
            type="button"
            size="lg"
            variant="subtle"
            color="danger"
            aria-label={t("splits.removeLine", { n: index + 1 })}
            disabled={drafts.length <= MIN_SPLIT_LINES}
            onClick={() => onChange(drafts.filter((d) => d.key !== draft.key))}
          >
            <IconTrash size={16} />
          </ActionIcon>
        </div>
      ))}
      <Group gap="sm" mt={8} align="center">
        <Button
          type="button"
          size="xs"
          variant="subtle"
          leftSection={<IconPlus size={14} />}
          onClick={() => onChange([...drafts, newDraft()])}
        >
          {t("splits.addLine")}
        </Button>
        <Button
          type="button"
          size="xs"
          variant="subtle"
          disabled={left === null || left === 0}
          onClick={assignRest}
        >
          {t("splits.assignRest")}
        </Button>
        <Text
          size="sm"
          role="status"
          aria-live="polite"
          className={styles.status}
          bg={left === null ? "transparent" : state.problem === null ? "success.6" : "warning.6"}
        >
          {state.problem === null ? (
            <IconCircleCheckFilled size={14} />
          ) : (
            <IconAlertTriangle size={14} />
          )}
          {left === null
            ? t("splits.needsTotal")
            : left === 0 && state.problem === "amount"
              ? t("transactions.errors.amountRequired")
              : left === 0
                ? t("splits.complete")
                : left > 0
                  ? t("splits.remaining", { amount: money(left, currency) })
                  : t("splits.over", { amount: money(-left, currency) })}
        </Text>
      </Group>
    </fieldset>
  );
}
