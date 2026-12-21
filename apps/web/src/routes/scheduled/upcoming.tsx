/** Scheduled transactions as the top lines of the register: the next occurrence, dimmed. */
import { addDays, categoryLabel } from "@budget-budget/core";
import { Box, Group, Paper, Table, Text } from "@mantine/core";
import { IconArrowsExchange, IconCalendarEvent, IconCalendarRepeat } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useFormat } from "../../i18n/format.ts";
import theme from "../../theme.module.css";
import { todayIso } from "../accounts/transaction-form.tsx";
import { scheduleView, type useScheduleControls } from "./controls.tsx";
import { useFrequencyLabel } from "./labels.ts";
import { type ScheduleRow, scheduledQuery } from "./queries.ts";

/** How far ahead the register shows scheduled transactions. */
export const UPCOMING_DAYS = 30;

/** The schedules of the register's account (none = all accounts), plus how many are due soon. */
export function useUpcoming(workspaceId: string, accountId: string | undefined) {
  const query = useQuery(scheduledQuery(workspaceId, accountId));
  const all = query.data?.scheduledTransactions ?? [];
  const horizon = addDays(todayIso(), UPCOMING_DAYS);
  // Latest first, like the transactions below them: the next one sits right above the list.
  const soon = all
    .filter((s) => s.nextDate <= horizon)
    .sort((a, b) => b.nextDate.localeCompare(a.nextDate));
  return { any: all.length > 0, soon };
}

/** One scheduled transaction as a register line: a table row (wide) or a card (phones). */
export function ScheduledLine({
  schedule,
  wide,
  showAccount,
  accountId,
  currency,
  canEdit,
  controls,
}: {
  schedule: ScheduleRow;
  wide: boolean;
  showAccount: boolean;
  accountId: string | undefined;
  currency: string;
  canEdit: boolean;
  controls: ReturnType<typeof useScheduleControls>;
}) {
  const { t } = useTranslation();
  const { money, calendarDate } = useFormat();
  const frequencyLabel = useFrequencyLabel();
  const view = scheduleView(schedule, accountId);
  const title = schedule.transferAccountId ? (
    <>
      <IconArrowsExchange
        size={14}
        aria-hidden
        style={{ verticalAlign: "middle", marginRight: 4 }}
      />
      {t(view.amount < 0 ? "transactions.transferOut" : "transactions.transferIn", {
        account: view.otherAccountName ?? "",
      })}
    </>
  ) : (
    schedule.payeeName
  );
  const Icon = schedule.frequency.unit === "once" ? IconCalendarEvent : IconCalendarRepeat;
  const icon = <Icon size={14} aria-label={t("scheduled.badge")} style={{ flexShrink: 0 }} />;
  const category = schedule.categoryName
    ? categoryLabel({ name: schedule.categoryName, icon: schedule.categoryIcon })
    : null;
  const detail = [frequencyLabel(schedule.frequency), schedule.memo].filter(Boolean).join(" · ");
  const outflow = view.amount < 0 ? money(-view.amount, currency) : "";
  const inflow = view.amount >= 0 ? money(view.amount, currency) : "";

  if (wide) {
    return (
      <Table.Tr c="dimmed" data-scheduled>
        <Table.Td>{calendarDate(schedule.nextDate)}</Table.Td>
        {showAccount && <Table.Td style={cell}>{view.accountName}</Table.Td>}
        <Table.Td style={cell}>
          <Group gap={6} wrap="nowrap">
            {icon}
            <Text inherit truncate>
              {title || schedule.memo || "–"}
            </Text>
          </Group>
        </Table.Td>
        <Table.Td style={cell}>{category}</Table.Td>
        <Table.Td style={cell} title={detail}>
          {detail}
        </Table.Td>
        <Table.Td className={theme.numeric}>{outflow}</Table.Td>
        <Table.Td className={theme.numeric}>{inflow}</Table.Td>
        <Table.Td>{controls.buttons(schedule, canEdit)}</Table.Td>
      </Table.Tr>
    );
  }
  return (
    <Paper withBorder p="sm" radius="sm" c="dimmed" data-scheduled>
      <Group justify="space-between" wrap="nowrap" align="flex-start">
        <Box style={{ minWidth: 0 }}>
          <Group gap={6} wrap="nowrap">
            {icon}
            <Text fw={500} truncate inherit>
              {title || schedule.memo || "–"}
            </Text>
          </Group>
          <Text size="xs">
            {calendarDate(schedule.nextDate)}
            {showAccount && ` · ${view.accountName}`}
          </Text>
          {category && <Text size="sm">{category}</Text>}
          <Text size="xs" truncate title={detail}>
            {detail}
          </Text>
        </Box>
        <Group gap={4} wrap="nowrap">
          <Text fw={500} inherit>
            {outflow ? `−${outflow}` : inflow}
          </Text>
          {controls.buttons(schedule, canEdit)}
        </Group>
      </Group>
    </Paper>
  );
}

const cell = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } as const;
