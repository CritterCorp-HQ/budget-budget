/** The projection of an investment: stacked contributions and gain over time, or the table. */
import {
  aggregateInvestment,
  type InvestmentProjection,
  type InvestmentRow,
  type MonthKey,
  type PlanTarget,
  type Resolution,
} from "@budget-budget/core";
import { CompositeChart } from "@mantine/charts";
import { Alert, Group, Paper, SegmentedControl, Stack, Table, Text, Title } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useFormat } from "../../../i18n/format.ts";
import theme from "../../../theme.module.css";
import { useStoredChoice } from "../loan/stored-choice.ts";
import { chartPoints, defaultResolution } from "./model.ts";
import type { InvestmentView } from "./queries.ts";

const VIEWS = ["chart", "table"] as const;
const RESOLUTIONS = ["month", "year"] as const;

interface Merged {
  key: string;
  plan?: InvestmentRow | undefined;
  scenario?: InvestmentRow | undefined;
}

/** The rows of both plans side by side, by period. */
function merge(plan: InvestmentRow[], scenario: InvestmentRow[]): Merged[] {
  const byKey = new Map<string, Merged>();
  for (const row of plan) byKey.set(row.key, { key: row.key, plan: row });
  for (const row of scenario) {
    byKey.set(row.key, { ...(byKey.get(row.key) ?? { key: row.key }), scenario: row });
  }
  return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export function ProjectionPanel({
  view,
  currency,
  projection,
  scenario,
}: {
  view: InvestmentView;
  currency: string;
  projection: InvestmentProjection;
  /** The simulator's scenario, drawn dashed and shown next to the current plan. */
  scenario?: InvestmentProjection | undefined;
}) {
  const { t } = useTranslation();
  const { money, monthShort } = useFormat();
  const [shown, setShown] = useStoredChoice("bb.investment.view", VIEWS, "chart");
  const [resolution, setResolution] = useStoredChoice<Resolution>(
    "bb.investment.resolution",
    RESOLUTIONS,
    defaultResolution(view.today, projection.endDate),
  );

  const baseline = useMemo(
    () => ({ contributed: view.contributed, balance: view.balance }),
    [view.contributed, view.balance],
  );
  const planRows = useMemo(
    () => aggregateInvestment(projection.steps, resolution, baseline),
    [projection, resolution, baseline],
  );
  const scenarioRows = useMemo(
    () => (scenario ? aggregateInvestment(scenario.steps, resolution, baseline) : []),
    [scenario, resolution, baseline],
  );
  const merged = useMemo(() => merge(planRows, scenarioRows), [planRows, scenarioRows]);

  const label = (key: string) => (resolution === "month" ? monthShort(key as MonthKey) : key);
  const points = useMemo(
    () =>
      chartPoints({
        months: view.months,
        today: view.today,
        resolution,
        plan: planRows,
        scenario: scenario ? scenarioRows : undefined,
      }),
    [view.months, view.today, resolution, planRows, scenario, scenarioRows],
  );
  const data = points.map(({ key, ...values }) => ({ period: label(key), ...values }));
  const todayLabel = label(
    resolution === "month" ? view.today.slice(0, 7) : view.today.slice(0, 4),
  );
  const target: PlanTarget = projection.target;

  return (
    <Paper withBorder p="md">
      <Stack gap="sm">
        <Group justify="space-between" align="center">
          <Title order={4}>{t("investment.projection.title")}</Title>
          <Group gap="xs">
            <SegmentedControl
              size="xs"
              value={shown}
              onChange={(value) => setShown(value as (typeof VIEWS)[number])}
              data={VIEWS.map((value) => ({ value, label: t(`investment.projection.${value}`) }))}
            />
            <SegmentedControl
              size="xs"
              value={resolution}
              onChange={(value) => setResolution(value as Resolution)}
              data={RESOLUTIONS.map((value) => ({
                value,
                label: t(`investment.projection.${value === "month" ? "monthly" : "yearly"}`),
              }))}
            />
          </Group>
        </Group>
        {target.kind === "amount" && projection.reachedDate === null && (
          <Alert color="warning" icon={<IconAlertTriangle size={16} />}>
            {t("investment.projection.neverReached", {
              amount: money(target.amount, currency),
              years: 50,
            })}
          </Alert>
        )}
        {merged.length === 0 ? (
          <Text c="dimmed">{t("investment.projection.empty")}</Text>
        ) : shown === "chart" ? (
          <CompositeChart
            h={{ base: 420, sm: 340 }}
            dataKey="period"
            data={data}
            withDots={false}
            curveType="linear"
            withLegend
            legendProps={{ verticalAlign: "bottom" }}
            valueFormatter={(value) => money(value, currency)}
            yAxisProps={{ width: 92 }}
            areaProps={{ stackId: "value" }}
            referenceLines={[
              { x: todayLabel, label: t("investment.projection.today"), color: "gray.6" },
              ...(target.kind === "amount"
                ? [
                    {
                      y: target.amount,
                      label: t("investment.projection.target", {
                        amount: money(target.amount, currency),
                      }),
                      color: "orange.6",
                    },
                  ]
                : []),
            ]}
            series={[
              {
                name: "contributed",
                label: t("investment.projection.contributions"),
                color: "blue.6",
                type: "area",
              },
              {
                name: "gain",
                label: t("investment.projection.gain"),
                color: "teal.6",
                type: "area",
              },
              {
                name: "projContributed",
                label: t("investment.projection.projContributions"),
                color: "blue.3",
                type: "area",
                strokeDasharray: "6 4",
              },
              {
                name: "projGain",
                label: t("investment.projection.projGain"),
                color: "teal.3",
                type: "area",
                strokeDasharray: "6 4",
              },
              ...(scenario
                ? ([
                    {
                      name: "scenarioValue",
                      label: t("investment.projection.scenarioValue"),
                      color: "grape.6",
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
                  <Table.Th>{t("investment.projection.period")}</Table.Th>
                  <Table.Th className={theme.numeric}>
                    {t("investment.projection.contribution")}
                  </Table.Th>
                  <Table.Th className={theme.numeric}>
                    {t("investment.projection.gainColumn")}
                  </Table.Th>
                  <Table.Th className={theme.numeric}>{t("investment.projection.value")}</Table.Th>
                  {scenario && (
                    <>
                      <Table.Th className={theme.numeric}>
                        {t("investment.projection.scenarioGain")}
                      </Table.Th>
                      <Table.Th className={theme.numeric}>
                        {t("investment.projection.scenarioValue")}
                      </Table.Th>
                    </>
                  )}
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {merged.map(({ key, plan, scenario: s }) => (
                  <Table.Tr key={key}>
                    <Table.Td>{label(key)}</Table.Td>
                    <Table.Td className={theme.numeric}>
                      {plan ? money(plan.contribution, currency) : ""}
                    </Table.Td>
                    <Table.Td className={theme.numeric}>
                      {plan ? money(plan.gain, currency) : ""}
                    </Table.Td>
                    <Table.Td className={theme.numeric} fw={600}>
                      {plan ? money(plan.value, currency) : ""}
                    </Table.Td>
                    {scenario && (
                      <>
                        <Table.Td className={theme.numeric}>
                          {s ? money(s.gain, currency) : ""}
                        </Table.Td>
                        <Table.Td className={theme.numeric} fw={600}>
                          {s ? money(s.value, currency) : ""}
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
          {t("investment.projection.note")}
        </Text>
      </Stack>
    </Paper>
  );
}
