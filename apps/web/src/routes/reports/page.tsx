/** `/workspaces/$workspaceId/reports`: spending, income vs. expense, net worth, runway. */
import { Stack, Tabs, Text, Title } from "@mantine/core";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { IncomeExpenseTab } from "./income-expense.tsx";
import { NetWorthTab } from "./net-worth.tsx";
import styles from "./reports.module.css";
import { RunwayTab } from "./runway.tsx";
import { SpendingTab } from "./spending.tsx";

export function ReportsPage() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<string | null>("spending");
  return (
    <Stack gap="sm" maw={1200}>
      <Stack gap={4}>
        <Title order={3}>{t("reports.title")}</Title>
        <Text size="sm" c="dimmed">
          {t("reports.intro")}
        </Text>
      </Stack>
      <Tabs value={tab} onChange={setTab} keepMounted={false}>
        <Tabs.List className={styles.tabs}>
          <Tabs.Tab value="spending">{t("reports.tabs.spending")}</Tabs.Tab>
          <Tabs.Tab value="incomeExpense">{t("reports.tabs.incomeExpense")}</Tabs.Tab>
          <Tabs.Tab value="netWorth">{t("reports.tabs.netWorth")}</Tabs.Tab>
          <Tabs.Tab value="runway">{t("reports.tabs.runway")}</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="spending" pt="md">
          <SpendingTab />
        </Tabs.Panel>
        <Tabs.Panel value="incomeExpense" pt="md">
          <IncomeExpenseTab />
        </Tabs.Panel>
        <Tabs.Panel value="netWorth" pt="md">
          <NetWorthTab />
        </Tabs.Panel>
        <Tabs.Panel value="runway" pt="md">
          <RunwayTab />
        </Tabs.Panel>
      </Tabs>
    </Stack>
  );
}
