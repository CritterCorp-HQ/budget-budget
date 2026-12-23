/** The projection of an investment: stacked contributions and gain over time, or the table. */
import {
  aggregateInvestment,
  aggregateRange,
  type InvestmentProjection,
  type InvestmentRange,
  type InvestmentRow,
  type MonthKey,
  type PlanTarget,
  priceRatio,
  type Resolution,
  scaleByRatio,
  targetAmountOn,
} from "@budget-budget/core";
import { CompositeChart } from "@mantine/charts";
import {
  Alert,
  Anchor,
  Group,
  Paper,
  SegmentedControl,
  Stack,
  Table,
  Text,
  Title,
} from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useFormat } from "../../../i18n/format.ts";
import theme from "../../../theme.module.css";
import { rateDisplayText } from "../loan/percent.ts";
import { useStoredChoice } from "../loan/stored-choice.ts";
import { chartPoints, defaultResolution, inflationOf, realHistory } from "./model.ts";
import { MONEY_VIEWS, type MoneyView } from "./money-view.ts";
import type { InvestmentView } from "./queries.ts";
import { useTargetLabel } from "./target-label.ts";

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
  workspaceId,
  view,
  currency,
  projection,
  scenario,
  range,
  contributed,
  real,
  onMoneyView,
  canEdit,
}: {
  workspaceId: string;
  view: InvestmentView;
  currency: string;
  projection: InvestmentProjection;
  /** The simulator's scenario, drawn dashed and shown next to the current plan. */
  scenario?: InvestmentProjection | undefined;
  /** The range around the scenario, or around the plan; absent without a volatility. */
  range?: InvestmentRange | undefined;
  /** Contributions up to today, in the money shown. */
  contributed: number;
  /** In today's purchasing power (the projections passed in already are). */
  real: boolean;
  onMoneyView: (value: MoneyView) => void;
  canEdit: boolean;
}) {
  const { t } = useTranslation();
  const { money, monthShort, locale } = useFormat();
  const targetLabel = useTargetLabel(currency);
  const [shown, setShown] = useStoredChoice("bb.investment.view", VIEWS, "chart");
  const [resolution, setResolution] = useStoredChoice<Resolution>(
    "bb.investment.resolution",
    RESOLUTIONS,
    defaultResolution(view.today, projection.endDate),
  );

  const baseline = useMemo(
    () => ({ contributed, balance: view.balance }),
    [contributed, view.balance],
  );
  const target: PlanTarget = projection.target;
  // A target is a horizontal line in the view it is meant in, else it rises or falls.
  const flat = target.kind !== "amount" || Boolean(target.priceBasis) === real;
  const targetOn = useMemo(() => {
    if (target.kind !== "amount" || flat) return undefined;
    const inflation = inflationOf(view);
    return (date: string) => {
      const nominal = targetAmountOn(target, date, inflation);
      return real ? scaleByRatio(nominal, priceRatio(inflation, date, view.today)) : nominal;
    };
  }, [target, flat, real, view]);
  const targetToday =
    target.kind === "amount" ? targetAmountOn(target, view.today, inflationOf(view)) : 0;
  const flatAmount = target.kind === "amount" ? (real ? targetToday : target.amount) : 0;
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
  const rangeRows = useMemo(
    () => (range ? aggregateRange(range, resolution) : undefined),
    [range, resolution],
  );
  // In today's purchasing power the past needs a price index.
  const history = useMemo(() => (real ? realHistory(view) : view.months), [real, view]);
  const points = useMemo(
    () =>
      chartPoints({
        months: history ?? [],
        today: view.today,
        resolution,
        plan: planRows,
        scenario: scenario ? scenarioRows : undefined,
        startAt: history ? undefined : baseline,
        targetOn,
        range: rangeRows,
        balance: view.balance,
      }),
    [
      history,
      view.today,
      view.balance,
      resolution,
      planRows,
      scenario,
      scenarioRows,
      baseline,
      targetOn,
      rangeRows,
    ],
  );
  const data = points.map(({ key, ...values }) => ({ period: label(key), ...values }));
  const todayLabel = label(
    resolution === "month" ? view.today.slice(0, 7) : view.today.slice(0, 4),
  );

  return (
    <Paper withBorder p="md">
      <Stack gap="sm">
        <Group justify="space-between" align="center">
          <Title order={4}>{t("investment.projection.title")}</Title>
          <Group gap="xs">
            <SegmentedControl
              size="xs"
              value={real ? "real" : "nominal"}
              onChange={(value) => onMoneyView(value as MoneyView)}
              data={MONEY_VIEWS.map((value) => ({
                value,
                label: t(`investment.projection.${value}`),
              }))}
            />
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
              amount: targetLabel(target, targetToday),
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
              ...(target.kind === "amount" && flat
                ? [
                    {
                      y: flatAmount,
                      label: t("investment.projection.target", {
                        amount: money(flatAmount, currency),
                      }),
                      color: "orange.6",
                    },
                  ]
                : []),
            ]}
            series={[
              // The past has no series in today's purchasing power.
              ...(history === null
                ? []
                : ([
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
                  ] as const)),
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
              ...(range
                ? ([
                    {
                      name: "rangeLow",
                      label: t("investment.projection.pessimistic"),
                      color: "red.6",
                      type: "line",
                      strokeDasharray: "2 3",
                    },
                    {
                      name: "rangeHigh",
                      label: t("investment.projection.optimistic"),
                      color: "green.8",
                      type: "line",
                      strokeDasharray: "2 3",
                    },
                  ] as const)
                : []),
              ...(targetOn
                ? ([
                    {
                      name: "target",
                      label: t("investment.projection.targetLine"),
                      color: "orange.6",
                      type: "line",
                    },
                  ] as const)
                : []),
            ]}
          />
        ) : (
          <Table.ScrollContainer minWidth={(scenario ? 760 : 520) + (range ? 360 : 0)} mah={420}>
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
                  {range && (
                    <>
                      <Table.Th className={theme.numeric}>
                        {t("investment.projection.pessimistic")}
                      </Table.Th>
                      <Table.Th className={theme.numeric}>
                        {t("investment.projection.median")}
                      </Table.Th>
                      <Table.Th className={theme.numeric}>
                        {t("investment.projection.optimistic")}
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
                    {range &&
                      (["low", "median", "high"] as const).map((part) => {
                        const value = rangeRows?.get(key)?.[part];
                        return (
                          <Table.Td key={part} className={theme.numeric}>
                            {value === undefined ? "" : money(value, currency)}
                          </Table.Td>
                        );
                      })}
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
        <Text size="xs" c="dimmed">
          {t("investment.projection.note")}
          {range && ` ${t("investment.projection.rangeNote")}`}
        </Text>
        <Text size="xs" c="dimmed">
          {t("investment.projection.inflation", {
            rate: rateDisplayText(view.expectedInflation, locale),
          })}{" "}
          {canEdit && (
            <Anchor
              renderRoot={(props) => (
                <Link {...props} to="/workspaces/$workspaceId/settings" params={{ workspaceId }} />
              )}
              size="xs"
            >
              {t("investment.projection.changeInflation")}
            </Anchor>
          )}
        </Text>
      </Stack>
    </Paper>
  );
}
