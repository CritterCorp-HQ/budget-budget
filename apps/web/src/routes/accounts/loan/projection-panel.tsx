/** The repayment projection of a loan: stacked bars and the debt line, or the table. */
import {
  aggregateProjection,
  MAX_PROJECTION_YEARS,
  type MonthKey,
  type PeriodRow,
  type Projection,
  type Resolution,
} from "@budget-budget/core";
import { CompositeChart } from "@mantine/charts";
import { Alert, Group, Paper, SegmentedControl, Stack, Table, Text, Title } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useFormat } from "../../../i18n/format.ts";
import theme from "../../../theme.module.css";
import { defaultResolution } from "./model.ts";
import { useStoredChoice } from "./stored-choice.ts";

const VIEWS = ["chart", "table"] as const;
const RESOLUTIONS = ["month", "year"] as const;

interface Merged {
  key: string;
  current?: PeriodRow | undefined;
  scenario?: PeriodRow | undefined;
}

/** The rows of both plans side by side, by period. */
function merge(current: PeriodRow[], scenario: PeriodRow[]): Merged[] {
  const byKey = new Map<string, Merged>();
  for (const row of current) byKey.set(row.key, { key: row.key, current: row });
  for (const row of scenario) {
    byKey.set(row.key, { ...(byKey.get(row.key) ?? { key: row.key }), scenario: row });
  }
  return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export function ProjectionPanel({
  today,
  currency,
  current,
  scenario,
}: {
  today: string;
  currency: string;
  current: Projection;
  /** The planner's scenario, drawn dashed and shown next to the current plan. */
  scenario?: Projection | undefined;
}) {
  const { t } = useTranslation();
  const { money, monthShort } = useFormat();
  const [view, setView] = useStoredChoice("bb.loan.view", VIEWS, "chart");
  const [resolution, setResolution] = useStoredChoice<Resolution>(
    "bb.loan.resolution",
    RESOLUTIONS,
    defaultResolution(today, current),
  );

  const merged = useMemo(
    () =>
      merge(
        aggregateProjection(current.steps, resolution),
        scenario ? aggregateProjection(scenario.steps, resolution) : [],
      ),
    [current, scenario, resolution],
  );
  const label = (key: string) => (resolution === "month" ? monthShort(key as MonthKey) : key);
  const data = merged.map(({ key, current: c, scenario: s }) => ({
    period: label(key),
    interest: c?.interest,
    principal: c?.principal,
    debt: c?.debt,
    scenarioInterest: s?.interest,
    scenarioDebt: s?.debt,
  }));

  return (
    <Paper withBorder p="md">
      <Stack gap="sm">
        <Group justify="space-between" align="center">
          <Title order={4}>{t("loan.projection.title")}</Title>
          <Group gap="xs">
            <SegmentedControl
              size="xs"
              value={view}
              onChange={(value) => setView(value as (typeof VIEWS)[number])}
              data={VIEWS.map((value) => ({ value, label: t(`loan.projection.${value}`) }))}
            />
            <SegmentedControl
              size="xs"
              value={resolution}
              onChange={(value) => setResolution(value as Resolution)}
              data={RESOLUTIONS.map((value) => ({
                value,
                label: t(`loan.projection.${value === "month" ? "monthly" : "yearly"}`),
              }))}
            />
          </Group>
        </Group>
        {current.neverEnds && (
          <Alert color="warning" icon={<IconAlertTriangle size={16} />}>
            {t("loan.projection.neverEnds", { years: MAX_PROJECTION_YEARS })}
          </Alert>
        )}
        {scenario?.neverEnds && !current.neverEnds && (
          <Alert color="warning" icon={<IconAlertTriangle size={16} />}>
            {t("loan.projection.scenarioNeverEnds", { years: MAX_PROJECTION_YEARS })}
          </Alert>
        )}
        {merged.length === 0 ? (
          <Text c="dimmed">{t("loan.projection.empty")}</Text>
        ) : view === "chart" ? (
          <CompositeChart
            h={{ base: 420, sm: 340 }}
            dataKey="period"
            data={data}
            withRightYAxis
            withDots={false}
            curveType="linear"
            withLegend
            legendProps={{ verticalAlign: "bottom" }}
            valueFormatter={(value) => money(value, currency)}
            yAxisProps={{ width: 84 }}
            rightYAxisProps={{ width: 92 }}
            barProps={{ stackId: "payment" }}
            series={[
              {
                name: "interest",
                label: t("loan.projection.interest"),
                color: "orange.6",
                type: "bar",
              },
              {
                name: "principal",
                label: t("loan.projection.principal"),
                color: "teal.6",
                type: "bar",
              },
              {
                name: "debt",
                label: t("loan.projection.debt"),
                color: "blue.6",
                type: "line",
                yAxisId: "right",
              },
              ...(scenario
                ? ([
                    {
                      name: "scenarioDebt",
                      label: t("loan.projection.scenarioDebt"),
                      color: "grape.6",
                      type: "line",
                      yAxisId: "right",
                      strokeDasharray: "6 4",
                    },
                    {
                      name: "scenarioInterest",
                      label: t("loan.projection.scenarioInterest"),
                      color: "orange.9",
                      type: "line",
                      strokeDasharray: "6 4",
                    },
                  ] as const)
                : []),
            ]}
          />
        ) : (
          <Table.ScrollContainer minWidth={scenario ? 760 : 520} mah={420}>
            <Table verticalSpacing={6} highlightOnHover stickyHeader>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>{t("loan.projection.period")}</Table.Th>
                  <Table.Th className={theme.numeric}>{t("loan.projection.payment")}</Table.Th>
                  <Table.Th className={theme.numeric}>{t("loan.projection.interest")}</Table.Th>
                  <Table.Th className={theme.numeric}>{t("loan.projection.principal")}</Table.Th>
                  <Table.Th className={theme.numeric}>{t("loan.projection.debt")}</Table.Th>
                  {scenario && (
                    <>
                      <Table.Th className={theme.numeric}>
                        {t("loan.projection.scenarioInterest")}
                      </Table.Th>
                      <Table.Th className={theme.numeric}>
                        {t("loan.projection.scenarioDebt")}
                      </Table.Th>
                    </>
                  )}
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {merged.map(({ key, current: c, scenario: s }) => (
                  <Table.Tr key={key}>
                    <Table.Td>{label(key)}</Table.Td>
                    <Table.Td className={theme.numeric}>
                      {c ? money(c.payment, currency) : ""}
                    </Table.Td>
                    <Table.Td className={theme.numeric}>
                      {c ? money(c.interest, currency) : ""}
                    </Table.Td>
                    <Table.Td className={theme.numeric}>
                      {c ? money(c.principal, currency) : ""}
                    </Table.Td>
                    <Table.Td className={theme.numeric} fw={600}>
                      {c ? money(c.debt, currency) : ""}
                    </Table.Td>
                    {scenario && (
                      <>
                        <Table.Td className={theme.numeric}>
                          {s ? money(s.interest, currency) : ""}
                        </Table.Td>
                        <Table.Td className={theme.numeric} fw={600}>
                          {s ? money(s.debt, currency) : ""}
                        </Table.Td>
                      </>
                    )}
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
        <Text size="xs" c="dimmed">
          {t("loan.projection.note")}
        </Text>
      </Stack>
    </Paper>
  );
}
