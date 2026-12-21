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
  Flex,
  Group,
  Select,
  Text,
  TextInput,
} from "@mantine/core";
import { IconPlus, IconTrash } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { AmountInput } from "../../amount-input.tsx";
import { useFormat } from "../../i18n/format.ts";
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
  categoryData,
}: {
  drafts: SplitDraft[];
  onChange: (drafts: SplitDraft[]) => void;
  total: number | null;
  direction: 1 | -1;
  currency: string;
  categoryData: ComboboxData;
}) {
  const { t } = useTranslation();
  const { money, parseMoney } = useFormat();
  const state = evaluateSplit(drafts, total, direction, (text) => parseMoney(text, currency));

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
    <fieldset
      aria-label={t("splits.title")}
      style={{ border: 0, padding: 0, margin: 0, width: "100%" }}
    >
      {drafts.map((draft, index) => (
        <Flex key={draft.key} wrap="wrap" gap="xs" align="flex-start" mt={index === 0 ? 0 : 6}>
          <Select
            aria-label={t("splits.category", { n: index + 1 })}
            style={{ flex: "1 1 180px", minWidth: 0 }}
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
            style={{ flex: "1 1 140px", minWidth: 0 }}
            autoComplete="off"
            value={draft.memo}
            onChange={(e) => change(draft.key, { memo: e.currentTarget.value })}
          />
          <AmountInput
            aria-label={t("splits.amount", { n: index + 1 })}
            placeholder="0,00"
            style={{ flex: "0 1 130px" }}
            styles={{ input: { textAlign: "right" } }}
            currency={currency}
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
        </Flex>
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
          c={left === 0 ? "teal" : left === null ? "dimmed" : "orange"}
        >
          {left === null
            ? t("splits.needsTotal")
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
