/** Net worth at the end of each month: assets, debts and net as an area chart. */

import { AreaChart } from "@mantine/charts";
import { Alert, Group, Paper, Skeleton, Stack, Table, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useCurrency } from "../../budget-settings.ts";
import { useCurrentWorkspace, useWorkspaceId } from "../workspaces.tsx";
import { useChartFormat } from "./chart-format.ts";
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
        <Alert color="red">{t("reports.loadFailed")}</Alert>
      ) : !report || !last ? (
        <Skeleton height={320} />
      ) : (
        <>
          <Group gap="xl">
            <Stat
              label={t("reports.netWorth")}
              value={money(last.net, currency)}
              color={last.net < 0 ? "red" : undefined}
            />
            <Stat label={t("reports.assets")} value={money(last.assets, currency)} />
            <Stat label={t("reports.debts")} value={money(last.debts, currency)} />
          </Group>
          <Paper withBorder p="md">
            <AreaChart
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
              withLegend
              legendProps={{ verticalAlign: "bottom", height: 40 }}
              valueFormatter={(value) => money(value, currency)}
              yAxisProps={{ width: 90 }}
            />
          </Paper>
          <Table.ScrollContainer minWidth={480}>
            <Table verticalSpacing={6} highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>{t("reports.monthEnd")}</Table.Th>
                  <Table.Th ta="right">{t("reports.assets")}</Table.Th>
                  <Table.Th ta="right">{t("reports.debts")}</Table.Th>
                  <Table.Th ta="right">{t("reports.net")}</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {[...report.points].reverse().map((point) => (
                  <Table.Tr key={point.month}>
                    <Table.Td>{monthShort(point.month)}</Table.Td>
                    <Table.Td ta="right">{money(point.assets, currency)}</Table.Td>
                    <Table.Td ta="right">{money(point.debts, currency)}</Table.Td>
                    <Table.Td ta="right" fw={600} c={point.net < 0 ? "red" : "inherit"}>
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
