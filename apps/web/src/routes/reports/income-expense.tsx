/** Income vs. expense per month: bar chart and table. */

import type { Series } from "@budget-budget/core";
import { BarChart } from "@mantine/charts";
import { Alert, Group, MultiSelect, Paper, Skeleton, Stack, Table, Text } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useCurrency } from "../../budget-settings.ts";
import theme from "../../theme.module.css";
import { accountsQuery } from "../accounts/queries.ts";
import { useWorkspaceId } from "../workspaces.tsx";
import { useChartFormat } from "./chart-format.ts";
import { ChartLegend } from "./chart-legend.tsx";
import { incomeExpenseQuery } from "./queries.ts";
import { initialSelection, RangeControls, type Selection } from "./range-controls.tsx";
import { Stat } from "./spending.tsx";

const PRESETS = [
  "default",
  "thisMonth",
  "last3",
  "last6",
  "last12",
  "thisYear",
  "lastYear",
] as const;

export function IncomeExpenseTab() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const currency = useCurrency();
  const { money, monthShort } = useChartFormat();
  const [selection, setSelection] = useState<Selection>(() => initialSelection("default"));
  const [accountIds, setAccountIds] = useState<string[]>([]);
  const accounts = useQuery(accountsQuery(workspaceId, true));
  const query = useQuery(incomeExpenseQuery(workspaceId, selection.range, accountIds));
  const report = query.data;

  const accountOptions = (accounts.data?.accounts ?? [])
    .filter((a) => a.onBudget)
    .map((a) => ({
      value: a.id,
      label: a.closedAt ? `${a.name} (${t("reports.closed")})` : a.name,
    }));

  const rows: { key: string; label: string; series: Series }[] = report
    ? [
        { key: "income", label: t("reports.income"), series: report.income },
        { key: "expense", label: t("reports.expense"), series: report.expense },
        { key: "net", label: t("reports.net"), series: report.net },
      ]
    : [];

  return (
    <Stack gap="lg">
      <Group align="flex-end" gap="sm">
        <RangeControls value={selection} onChange={setSelection} presets={PRESETS} />
        <MultiSelect
          variant="quiet"
          label={t("reports.accounts")}
          placeholder={t("reports.allOnBudget")}
          data={accountOptions}
          value={accountIds}
          onChange={setAccountIds}
          clearable
          searchable
          miw={220}
        />
      </Group>
      {query.isError ? (
        <Alert icon={<IconAlertTriangle size={18} />} color="danger">
          {t("reports.loadFailed")}
        </Alert>
      ) : !report ? (
        <Skeleton height={320} />
      ) : (
        <>
          <Group gap="sm">
            <Stat label={t("reports.income")} value={money(report.income.total, currency)} />
            <Stat label={t("reports.expense")} value={money(report.expense.total, currency)} />
            <Stat
              label={t("reports.net")}
              value={money(report.net.total, currency)}
              negative={report.net.total < 0}
            />
          </Group>
          <Paper withBorder p="sm">
            <BarChart
              textColor="var(--cc-ink)"
              gridColor="var(--mantine-color-gray-3)"
              h={300}
              dataKey="month"
              data={report.months.map((month, i) => ({
                month: monthShort(month),
                income: report.income.perMonth[i] ?? 0,
                expense: report.expense.perMonth[i] ?? 0,
              }))}
              series={[
                { name: "income", label: t("reports.income"), color: "teal.6" },
                { name: "expense", label: t("reports.expense"), color: "orange.6" },
              ]}
              valueFormatter={(value) => money(value, currency)}
              yAxisProps={{ width: 80 }}
            />
            <ChartLegend
              items={[
                { label: t("reports.income"), color: "teal.6" },
                { label: t("reports.expense"), color: "orange.6" },
              ]}
            />
          </Paper>
          <Table.ScrollContainer minWidth={560}>
            <Table verticalSpacing={6} highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th />
                  {report.months.map((month) => (
                    <Table.Th key={month} className={theme.numeric}>
                      {monthShort(month)}
                    </Table.Th>
                  ))}
                  <Table.Th className={theme.numeric}>{t("reports.total")}</Table.Th>
                  <Table.Th className={theme.numeric}>{t("reports.average")}</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {rows.map((row) => (
                  <Table.Tr key={row.key} fw={row.key === "net" ? 600 : undefined}>
                    <Table.Td>{row.label}</Table.Td>
                    {row.series.perMonth.map((value, i) => (
                      <Table.Td
                        key={report.months[i]}
                        className={theme.numeric}
                        fw={row.key === "net" && value < 0 ? 700 : undefined}
                      >
                        {money(value, currency)}
                      </Table.Td>
                    ))}
                    <Table.Td className={theme.numeric}>
                      {money(row.series.total, currency)}
                    </Table.Td>
                    <Table.Td className={theme.numeric}>
                      {money(row.series.average, currency)}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
          <Text size="xs" c="dimmed">
            {t("reports.incomeExpenseNote")}
          </Text>
        </>
      )}
    </Stack>
  );
}
