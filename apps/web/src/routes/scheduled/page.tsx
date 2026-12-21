/** `/workspaces/$workspaceId/scheduled`: all scheduled (recurring and future-dated) transactions. */

import { categoryLabel } from "@budget-budget/core";
import { Alert, Badge, Button, Group, Skeleton, Stack, Table, Text, Title } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { IconAlertTriangle, IconArrowsExchange, IconPlus } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useCurrency } from "../../budget-settings.ts";
import { useFormat } from "../../i18n/format.ts";
import theme from "../../theme.module.css";
import { useCurrentWorkspace, useWorkspaceId } from "../workspaces.tsx";
import { scheduleView, useScheduleControls } from "./controls.tsx";
import { useFrequencyLabel } from "./labels.ts";
import styles from "./page.module.css";
import { scheduledQuery } from "./queries.ts";

export function ScheduledPage() {
  const { t } = useTranslation();
  const { money, calendarDate } = useFormat();
  const frequencyLabel = useFrequencyLabel();
  const workspaceId = useWorkspaceId();
  const budget = useCurrentWorkspace();
  const currency = useCurrency();
  const canEdit = budget?.role !== "viewer";
  const query = useQuery(scheduledQuery(workspaceId));
  const controls = useScheduleControls(workspaceId, currency);
  const phone = useMediaQuery("(max-width: 48em)");
  const rows = query.data?.scheduledTransactions ?? [];

  const entries = rows.map((schedule) => {
    const view = scheduleView(schedule, undefined);
    const date = calendarDate(schedule.nextDate);
    const account = (
      <>
        {schedule.accountName}
        {schedule.accountClosed && (
          <Badge ml={6} size="xs" variant="light" color="gray">
            {t("accounts.closed")}
          </Badge>
        )}
      </>
    );
    const payee = (
      <>
        {schedule.transferAccountId ? (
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
        )}
      </>
    );
    const category = (
      <>
        {schedule.categoryName &&
          categoryLabel({ name: schedule.categoryName, icon: schedule.categoryIcon })}
      </>
    );
    const frequency = (
      <>
        {frequencyLabel(schedule.frequency)}
        {schedule.endDate && (
          <Text span size="xs" c="dimmed">
            {" "}
            {t("scheduled.until", { date: calendarDate(schedule.endDate) })}
          </Text>
        )}
      </>
    );
    const amount = money(schedule.amount, currency);
    const actions = controls.buttons(schedule, canEdit);

    if (phone)
      return (
        <li key={schedule.id} className={styles.entry}>
          <div className={styles.summary}>
            <Text size="xs">{date}</Text>
            <Text size="sm" fw={500}>
              {payee}
            </Text>
            <Text size="sm" className={theme.numeric} fw={schedule.amount < 0 ? 700 : undefined}>
              {amount}
            </Text>
          </div>
          <Text size="xs" c="dimmed">
            {account} · {schedule.categoryName && <>{category} · </>}
            {frequency}
          </Text>
          {canEdit && <Group justify="flex-end">{actions}</Group>}
        </li>
      );
    return (
      <Table.Tr key={schedule.id}>
        <Table.Td>{date}</Table.Td>
        <Table.Td>{account}</Table.Td>
        <Table.Td>{payee}</Table.Td>
        <Table.Td>{category}</Table.Td>
        <Table.Td>{frequency}</Table.Td>
        <Table.Td className={theme.numeric} fw={schedule.amount < 0 ? 700 : undefined}>
          {amount}
        </Table.Td>
        <Table.Td>{actions}</Table.Td>
      </Table.Tr>
    );
  });
  return (
    <Stack gap="lg" maw={1100}>
      <Group justify="space-between" align="flex-start">
        <Stack gap={4}>
          <Title order={2}>{t("scheduled.title")}</Title>
          <Text size="sm" c="dimmed">
            {t("scheduled.intro")}
          </Text>
        </Stack>
        {canEdit && (
          <Button leftSection={<IconPlus size={16} />} onClick={controls.add}>
            {t("scheduled.add")}
          </Button>
        )}
      </Group>

      {query.isPending ? (
        <Skeleton height={64} />
      ) : query.isError ? (
        <Alert icon={<IconAlertTriangle size={18} />} color="danger">
          {t("scheduled.loadFailed")}
        </Alert>
      ) : rows.length === 0 ? (
        <Text c="dimmed">{t("scheduled.empty")}</Text>
      ) : phone ? (
        <ul className={styles.register}>{entries}</ul>
      ) : (
        <Table.ScrollContainer minWidth={760}>
          <Table verticalSpacing={6} highlightOnHover>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t("scheduled.nextDate")}</Table.Th>
                <Table.Th>{t("transactions.account")}</Table.Th>
                <Table.Th>{t("transactions.payee")}</Table.Th>
                <Table.Th>{t("transactions.category")}</Table.Th>
                <Table.Th>{t("transactions.repeat")}</Table.Th>
                <Table.Th className={theme.numeric}>{t("scheduled.amount")}</Table.Th>
                <Table.Th w={130} />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>{entries}</Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
      {controls.dialogs}
    </Stack>
  );
}
