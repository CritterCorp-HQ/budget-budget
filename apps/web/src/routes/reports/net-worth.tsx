/** Net worth at the end of each month: assets, debts and net as an area chart. */

import { AreaChart } from "@mantine/charts";
import { Alert, Group, Paper, Skeleton, Stack, Table, Text } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useCurrency } from "../../budget-settings.ts";
import theme from "../../theme.module.css";
import { useWorkspaceId } from "../workspaces.tsx";
import { useChartFormat } from "./chart-format.ts";
import { ChartLegend } from "./chart-legend.tsx";
import { netWorthQuery } from "./queries.ts";
import { initialSelection, RangeControls, type Selection } from "./range-controls.tsx";
import { Stat } from "./spending.tsx";

const PRESETS = ["last12", "last24", "thisYear", "lastYear"] as const;

export function NetWorthTab() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const currency = useCurrency();
  const { money, monthShort } = useChartFormat();
  const [selection, setSelection] = useState<Selection>(() => initialSelection("last12"));
  const query = useQuery(netWorthQuery(workspaceId, selection.range));
  const report = query.data;
  const last = report?.current;

  return (
    <Stack gap="lg">
      <RangeControls value={selection} onChange={setSelection} presets={PRESETS} />
      {query.isError ? (
        <Alert icon={<IconAlertTriangle size={18} />} color="danger">
          {t("reports.loadFailed")}
        </Alert>
      ) : !report || !last ? (
        <Skeleton height={320} />
      ) : (
        <>
          <Group gap="sm">
            <Stat
              label={t("reports.netWorth")}
              value={money(last.net, currency)}
              negative={last.net < 0}
            />
            <Stat label={t("reports.assets")} value={money(last.assets, currency)} />
            <Stat label={t("reports.debts")} value={money(last.debts, currency)} />
          </Group>
          <Paper withBorder p="sm">
            <AreaChart
              textColor="var(--cc-ink)"
              gridColor="var(--mantine-color-gray-3)"
              h={320}
              dataKey="month"
              data={report.points.map((point) => ({
                month: monthShort(point.month),
                assets: point.assets,
                debts: point.debts,
                net: point.net,
              }))}
              series={[
                { name: "assets", label: t("reports.assets"), color: "teal.6" },
                { name: "debts", label: t("reports.debts"), color: "red.6" },
                { name: "net", label: t("reports.net"), color: "blue.6" },
              ]}
              curveType="linear"
              valueFormatter={(value) => money(value, currency)}
              yAxisProps={{ width: 90 }}
            />
            <ChartLegend
              items={[
                { label: t("reports.assets"), color: "teal.6" },
                { label: t("reports.debts"), color: "red.6" },
                { label: t("reports.net"), color: "blue.6" },
              ]}
            />
          </Paper>
          <Table.ScrollContainer minWidth={480}>
            <Table verticalSpacing={6} highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>{t("reports.monthEnd")}</Table.Th>
                  <Table.Th className={theme.numeric}>{t("reports.assets")}</Table.Th>
                  <Table.Th className={theme.numeric}>{t("reports.debts")}</Table.Th>
                  <Table.Th className={theme.numeric}>{t("reports.net")}</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {[...report.points].reverse().map((point) => (
                  <Table.Tr key={point.month}>
                    <Table.Td>{monthShort(point.month)}</Table.Td>
                    <Table.Td className={theme.numeric}>{money(point.assets, currency)}</Table.Td>
                    <Table.Td className={theme.numeric}>{money(point.debts, currency)}</Table.Td>
                    <Table.Td className={theme.numeric} fw={600}>
                      {money(point.net, currency)}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
          <Text size="xs" c="dimmed">
            {t("reports.netWorthNote")}
          </Text>
        </>
      )}
    </Stack>
  );
}
