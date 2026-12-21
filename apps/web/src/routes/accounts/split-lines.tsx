/**
 * How a split transaction (ADR 0014) shows in the register: "Aufgeteilt (3)" in the category
 * column, expandable (click, or the arrow keys on the focused row) into its lines.
 */

import { Box, Group, Table, Text, UnstyledButton } from "@mantine/core";
import { IconAlertTriangle, IconChevronDown, IconChevronRight } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { useCurrency } from "../../budget-settings.ts";
import { useFormat } from "../../i18n/format.ts";
import theme from "../../theme.module.css";
import styles from "./accounts.module.css";
import type { TransactionRow } from "./queries.ts";

type Line = TransactionRow["splits"][number];

function useLineText(categoryNames: Map<string, string>) {
  const { t } = useTranslation();
  const { money } = useFormat();
  const currency = useCurrency();
  return {
    category: (line: Line) =>
      line.categoryId ? (
        (categoryNames.get(line.categoryId) ?? "")
      ) : (
        <Text span size="sm" className={styles.status} bg="warning.6">
          <IconAlertTriangle size={14} />
          {t("transactions.uncategorized")}
        </Text>
      ),
    outflow: (line: Line) => (line.amount < 0 ? money(-line.amount, currency) : ""),
    inflow: (line: Line) => (line.amount >= 0 ? money(line.amount, currency) : ""),
  };
}

/** The category cell of a split row: toggles the lines. */
export function SplitToggle({
  count,
  expanded,
  onToggle,
}: {
  count: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const Icon = expanded ? IconChevronDown : IconChevronRight;
  return (
    <UnstyledButton
      type="button"
      aria-expanded={expanded}
      aria-label={expanded ? t("splits.collapse") : t("splits.expand")}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
    >
      <Group gap={4} wrap="nowrap">
        <Icon size={14} aria-hidden />
        <Text span size="sm" fs="italic">
          {t("splits.label", { count })}
        </Text>
      </Group>
    </UnstyledButton>
  );
}

/** The lines as indented table rows under the split's own row (wide screens). */
export function SplitLineRows({
  row,
  categoryNames,
  showAccount,
}: {
  row: TransactionRow;
  categoryNames: Map<string, string>;
  showAccount: boolean;
}) {
  const text = useLineText(categoryNames);
  return (
    <>
      {row.splits.map((line) => (
        <Table.Tr key={line.id}>
          <Table.Td />
          {showAccount && <Table.Td />}
          <Table.Td c="dimmed" pl="xl">
            {line.payeeName}
          </Table.Td>
          <Table.Td pl="md">{text.category(line)}</Table.Td>
          <Table.Td c="dimmed">
            <Text truncate inherit maw={320} title={line.memo || undefined}>
              {line.memo}
            </Text>
          </Table.Td>
          <Table.Td className={theme.numeric}>{text.outflow(line)}</Table.Td>
          <Table.Td className={theme.numeric}>{text.inflow(line)}</Table.Td>
          <Table.Td />
        </Table.Tr>
      ))}
    </>
  );
}

/** The lines as an indented list inside a phone card. */
export function SplitLineList({
  row,
  categoryNames,
}: {
  row: TransactionRow;
  categoryNames: Map<string, string>;
}) {
  const text = useLineText(categoryNames);
  return (
    <Box pl="md" mt={4}>
      {row.splits.map((line) => (
        <Group key={line.id} justify="space-between" wrap="nowrap" gap="xs">
          <Text size="sm" truncate>
            {text.category(line)}
            {line.memo && (
              <Text span c="dimmed" size="xs">
                {" · "}
                {line.memo}
              </Text>
            )}
          </Text>
          <Text size="sm" className={theme.numeric}>
            {line.amount < 0 ? `−${text.outflow(line)}` : text.inflow(line)}
          </Text>
        </Group>
      ))}
    </Box>
  );
}
