import { IconAlertTriangle } from "@tabler/icons-react";
import theme from "../../theme.module.css";
/** Runway ("Puffer"): how many days the available money lasts at the usual spending. */

import { LineChart } from "@mantine/charts";
import { Alert, Group, MultiSelect, Paper, Skeleton, Stack, Table, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useCurrency } from "../../budget-settings.ts";
import { accountsQuery } from "../accounts/queries.ts";
import { useWorkspaceId } from "../workspaces.tsx";
import { useChartFormat } from "./chart-format.ts";
import { runwayQuery } from "./queries.ts";
import { initialSelection, RangeControls, type Selection } from "./range-controls.tsx";
import { Stat } from "./spending.tsx";

const PRESETS = ["last12", "last24", "thisYear", "lastYear"] as const;
const NO_VALUE = "–";

export function RunwayTab() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const currency = useCurrency();
  const { money, monthShort } = useChartFormat();
  const [selection, setSelection] = useState<Selection>(() => initialSelection("last12"));
  const [accountIds, setAccountIds] = useState<string[]>([]);
  const accounts = useQuery(accountsQuery(workspaceId, true));
  const query = useQuery(runwayQuery(workspaceId, selection.range, accountIds));
  const report = query.data;

  const days = (value: number | null) =>
    value === null ? NO_VALUE : t("reports.runway.days", { count: value });
  const accountOptions = (accounts.data?.accounts ?? [])
    .filter((a) => a.onBudget)
    .map((a) => ({
      value: a.id,
      label: a.closedAt ? `${a.name} (${t("reports.closed")})` : a.name,
    }));

  return (
    <Stack gap="lg">
      <Text size="sm">{t("reports.runway.explanation")}</Text>
      <Group align="flex-end" gap="sm">
        <RangeControls value={selection} onChange={setSelection} presets={PRESETS} />
        <MultiSelect
          variant="quiet"
          label={t("reports.accounts")}
          placeholder={t("reports.runway.accountsPlaceholder")}
          data={accountOptions}
          value={accountIds}
          onChange={setAccountIds}
          clearable
          searchable
          miw={280}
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
            <Stat label={t("reports.runway.today")} value={days(report.current.days)} />
            <Stat
              label={t("reports.runway.available")}
              value={money(report.current.available, currency)}
              negative={report.current.available < 0}
            />
            <Stat
              label={t("reports.runway.averageSpending")}
              value={money(report.current.averageSpending, currency)}
            />
          </Group>
          <Paper withBorder p="sm">
            <LineChart
              textColor="var(--cc-ink)"
              gridColor="var(--mantine-color-gray-3)"
              h={320}
              dataKey="month"
              data={report.points.map((point) => ({
                month: monthShort(point.month),
                days: point.days,
              }))}
              series={[{ name: "days", label: t("reports.runway.runway"), color: "green.6" }]}
              curveType="linear"
              valueFormatter={(value) => t("reports.runway.days", { count: value })}
              yAxisProps={{ width: 60 }}
            />
          </Paper>
          <Table.ScrollContainer minWidth={480}>
            <Table verticalSpacing={6} highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>{t("reports.monthEnd")}</Table.Th>
                  <Table.Th className={theme.numeric}>{t("reports.runway.available")}</Table.Th>
                  <Table.Th className={theme.numeric}>
                    {t("reports.runway.averageSpending")}
                  </Table.Th>
                  <Table.Th className={theme.numeric}>{t("reports.runway.runway")}</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {[...report.points].reverse().map((point) => (
                  <Table.Tr key={point.month}>
                    <Table.Td>{monthShort(point.month)}</Table.Td>
                    <Table.Td className={theme.numeric} fw={point.available < 0 ? 700 : undefined}>
                      {money(point.available, currency)}
                    </Table.Td>
                    <Table.Td className={theme.numeric}>
                      {money(point.averageSpending, currency)}
                    </Table.Td>
                    <Table.Td className={theme.numeric} fw={600}>
                      {days(point.days)}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
          <Text size="xs" c="dimmed">
            {t("reports.runway.note")}
          </Text>
        </>
      )}
    </Stack>
  );
}
