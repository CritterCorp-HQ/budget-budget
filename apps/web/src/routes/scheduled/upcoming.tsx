/** The "geplant" block above the register: the next occurrence of each schedule that is due soon. */
import { addDays, categoryLabel } from "@budget-budget/core";
import { Anchor, Badge, Box, Group, Paper, Stack, Text } from "@mantine/core";
import { IconArrowsExchange, IconCalendarEvent, IconCalendarRepeat } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useFormat } from "../../i18n/format.ts";
import { todayIso } from "../accounts/transaction-form.tsx";
import { scheduleView, useScheduleControls } from "./controls.tsx";
import { useFrequencyLabel } from "./labels.ts";
import { scheduledQuery } from "./queries.ts";

/** How far ahead the register shows scheduled transactions. */
export const UPCOMING_DAYS = 30;

export function UpcomingScheduled({
  budgetId,
  currency,
  accountId,
  canEdit,
}: {
  budgetId: string;
  currency: string;
  /** The register's account; none = all accounts. */
  accountId: string | undefined;
  canEdit: boolean;
}) {
  const { t } = useTranslation();
  const { money, calendarDate } = useFormat();
  const frequencyLabel = useFrequencyLabel();
  const query = useQuery(scheduledQuery(budgetId, accountId));
  const controls = useScheduleControls(budgetId, currency, accountId);

  const all = query.data?.scheduledTransactions ?? [];
  const horizon = addDays(todayIso(), UPCOMING_DAYS);
  const soon = all.filter((s) => s.nextDate <= horizon);
  if (all.length === 0) return null;

  return (
    <Paper withBorder p="sm" radius="md" aria-label={t("scheduled.upcoming")}>
      <Stack gap="xs">
        <Group justify="space-between">
          <Text fw={600} size="sm">
            {t("scheduled.upcoming")}
          </Text>
          <Anchor
            size="sm"
            renderRoot={(props) => (
              <Link to="/budgets/$budgetId/scheduled" params={{ budgetId }} {...props} />
            )}
          >
            {all.length > soon.length
              ? t("scheduled.showAllMore", { count: all.length - soon.length })
              : t("scheduled.showAll")}
          </Anchor>
        </Group>
        {soon.length === 0 && (
          <Text size="sm" c="dimmed">
            {t("scheduled.nothingSoon", { days: UPCOMING_DAYS })}
          </Text>
        )}
        {soon.map((schedule) => {
          const view = scheduleView(schedule, accountId);
          const title = schedule.transferAccountId
            ? t(view.amount < 0 ? "transactions.transferOut" : "transactions.transferIn", {
                account: view.otherAccountName ?? "",
              })
            : schedule.payeeName;
          const Icon = schedule.frequency.unit === "once" ? IconCalendarEvent : IconCalendarRepeat;
          return (
            <Group
              key={schedule.id}
              justify="space-between"
              wrap="nowrap"
              gap="xs"
              style={{ opacity: 0.75 }}
            >
              <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
                <Icon size={18} aria-hidden style={{ flexShrink: 0 }} />
                <Box style={{ minWidth: 0 }}>
                  <Text size="sm" truncate>
                    <Text span fw={500}>
                      {calendarDate(schedule.nextDate)}
                    </Text>
                    {" · "}
                    {schedule.transferAccountId && (
                      <IconArrowsExchange
                        size={14}
                        aria-hidden
                        style={{ verticalAlign: "middle", marginRight: 4 }}
                      />
                    )}
                    {title || schedule.memo || "–"}
                    {!accountId && ` · ${view.accountName}`}
                  </Text>
                  <Text size="xs" c="dimmed" truncate>
                    {frequencyLabel(schedule.frequency)}
                    {schedule.categoryName &&
                      ` · ${categoryLabel({ name: schedule.categoryName, icon: schedule.categoryIcon })}`}
                    {schedule.memo && title && ` · ${schedule.memo}`}
                  </Text>
                </Box>
              </Group>
              <Group gap="xs" wrap="nowrap">
                <Badge size="xs" variant="light" color="gray" visibleFrom="sm">
                  {t("scheduled.badge")}
                </Badge>
                <Text size="sm" fw={500} {...(view.amount >= 0 && { c: "teal" })}>
                  {view.amount < 0
                    ? `−${money(-view.amount, currency)}`
                    : money(view.amount, currency)}
                </Text>
                {controls.buttons(schedule, canEdit)}
              </Group>
            </Group>
          );
        })}
        {controls.dialogs}
      </Stack>
    </Paper>
  );
}
