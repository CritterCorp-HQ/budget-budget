/** Spending report: donut by group (drill-down to categories), stacked bars per month, table. */

import { averagePerMonth, categoryLabel, shareBasisPoints } from "@budget-budget/core";
import { BarChart, DonutChart } from "@mantine/charts";
import {
  Alert,
  Anchor,
  Button,
  Group,
  MultiSelect,
  Paper,
  SimpleGrid,
  Skeleton,
  Stack,
  Table,
  Text,
  Title,
} from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { categoriesQuery } from "../../budget-screen/data.ts";
import { useCurrency } from "../../budget-settings.ts";
import theme from "../../theme.module.css";
import { accountsQuery } from "../accounts/queries.ts";
import { useWorkspaceId } from "../workspaces.tsx";
import { colorAt, NONE_COLOR, useChartFormat } from "./chart-format.ts";
import { ChartLegend } from "./chart-legend.tsx";
import { type SpendingReport, spendingQuery } from "./queries.ts";
import { initialSelection, RangeControls, type Selection } from "./range-controls.tsx";
import styles from "./reports.module.css";

const PRESETS = [
  "default",
  "thisMonth",
  "last3",
  "last6",
  "last12",
  "thisYear",
  "lastYear",
] as const;

interface Row {
  key: string;
  groupId: string | null;
  name: string;
  perMonth: number[];
  total: number;
  average: number;
  shareBp: number;
}

/** Sums category rows into group rows (integer math), keeping the order of the largest first. */
function groupRows(report: SpendingReport, uncategorizedLabel: string) {
  const months = report.months.length;
  const groups = new Map<string, Row & { categories: Row[] }>();
  for (const category of report.categories) {
    const groupKey = category.categoryId === null ? "none" : (category.groupId ?? "none");
    let group = groups.get(groupKey);
    if (!group) {
      group = {
        key: groupKey,
        groupId: category.categoryId === null ? null : category.groupId,
        name: category.categoryId === null ? uncategorizedLabel : (category.groupName ?? ""),
        perMonth: Array.from({ length: months }, () => 0),
        total: 0,
        average: 0,
        shareBp: 0,
        categories: [],
      };
      groups.set(groupKey, group);
    }
    group.categories.push({
      key: category.categoryId ?? "none",
      groupId: category.groupId,
      name:
        category.name === null
          ? uncategorizedLabel
          : categoryLabel({ name: category.name, icon: category.icon }),
      perMonth: category.perMonth,
      total: category.total,
      average: category.average,
      shareBp: category.shareBp,
    });
    category.perMonth.forEach((value, i) => {
      group.perMonth[i] = (group.perMonth[i] ?? 0) + value;
    });
    group.total += category.total;
  }
  const list = [...groups.values()].map((group) => ({
    ...group,
    average: averagePerMonth(group.total, months),
    shareBp: shareBasisPoints(group.total, report.total.total),
  }));
  return list.sort((a, b) => b.total - a.total);
}

export function SpendingTab() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const currency = useCurrency();
  const { money, percent, monthShort } = useChartFormat();
  const [selection, setSelection] = useState<Selection>(() => initialSelection("default"));
  const [accountIds, setAccountIds] = useState<string[]>([]);
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [categoryIds, setCategoryIds] = useState<string[]>([]);
  const [drill, setDrill] = useState<string | null>(null);

  const accounts = useQuery(accountsQuery(workspaceId, true));
  const categoryList = useQuery(categoriesQuery(workspaceId));

  // A selected group stands for all of its categories.
  const effectiveCategoryIds = useMemo(() => {
    const ids = new Set(categoryIds);
    for (const group of categoryList.data?.groups ?? []) {
      if (groupIds.includes(group.id)) for (const c of group.categories) ids.add(c.id);
    }
    return [...ids];
  }, [categoryIds, groupIds, categoryList.data]);

  const query = useQuery(
    spendingQuery(workspaceId, selection.range, accountIds, effectiveCategoryIds),
  );
  const report = query.data;
  const groups = useMemo(
    () => (report ? groupRows(report, t("reports.uncategorized")) : []),
    [report, t],
  );
  const drilled = drill ? groups.find((g) => g.key === drill) : undefined;

  const donut = (drilled ? drilled.categories : groups)
    .map((row, i) => ({
      name: row.name,
      value: row.total,
      color: row.key === "none" ? NONE_COLOR : colorAt(i),
      key: row.key,
    }))
    .filter((slice) => slice.value > 0);

  const barSeries = groups.map((group, i) => ({
    name: `g${i}`,
    label: group.name,
    color: group.key === "none" ? NONE_COLOR : colorAt(i),
  }));
  const barData = (report?.months ?? []).map((month, index) => ({
    month: monthShort(month),
    ...Object.fromEntries(groups.map((group, i) => [`g${i}`, group.perMonth[index] ?? 0])),
  }));

  const accountOptions = (accounts.data?.accounts ?? [])
    .filter((a) => a.onBudget)
    .map((a) => ({
      value: a.id,
      label: a.closedAt ? `${a.name} (${t("reports.closed")})` : a.name,
    }));
  const groupOptions = (categoryList.data?.groups ?? []).map((g) => ({
    value: g.id,
    label: g.name,
  }));
  const categoryOptions = (categoryList.data?.groups ?? []).map((g) => ({
    group: g.name,
    items: g.categories.map((c) => ({ value: c.id, label: categoryLabel(c) })),
  }));

  return (
    <Stack gap="lg">
      <Group align="flex-end" gap="sm">
        <RangeControls value={selection} onChange={setSelection} presets={PRESETS} />
      </Group>
      <SimpleGrid cols={{ base: 1, md: 3 }}>
        <MultiSelect
          variant="quiet"
          label={t("reports.accounts")}
          placeholder={t("reports.allOnBudget")}
          data={accountOptions}
          value={accountIds}
          onChange={setAccountIds}
          clearable
          searchable
        />
        <MultiSelect
          variant="quiet"
          label={t("reports.groups")}
          placeholder={t("reports.all")}
          data={groupOptions}
          value={groupIds}
          onChange={setGroupIds}
          clearable
          searchable
        />
        <MultiSelect
          variant="quiet"
          label={t("reports.categories")}
          placeholder={t("reports.all")}
          data={categoryOptions}
          value={categoryIds}
          onChange={setCategoryIds}
          clearable
          searchable
        />
      </SimpleGrid>

      {query.isError ? (
        <Alert icon={<IconAlertTriangle size={18} />} color="danger">
          {t("reports.loadFailed")}
        </Alert>
      ) : !report ? (
        <Skeleton height={320} />
      ) : groups.length === 0 ? (
        <Text c="dimmed">{t("reports.empty")}</Text>
      ) : (
        <>
          <Group gap="sm">
            <Stat label={t("reports.totalSpending")} value={money(report.total.total, currency)} />
            <Stat
              label={t("reports.averagePerMonth")}
              value={money(report.total.average, currency)}
            />
          </Group>

          <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="lg">
            <Paper withBorder p="sm">
              <Group justify="space-between" mb="sm" wrap="nowrap">
                <Title order={5}>
                  {drilled
                    ? t("reports.categoriesOf", { group: drilled.name })
                    : t("reports.byGroup")}
                </Title>
                {drilled && (
                  <Button size="compact-xs" variant="subtle" onClick={() => setDrill(null)}>
                    {t("reports.back")}
                  </Button>
                )}
              </Group>
              {donut.length === 0 ? (
                <Text c="dimmed" size="sm">
                  {t("reports.empty")}
                </Text>
              ) : (
                <Stack align="center" gap="sm">
                  <DonutChart
                    data={donut}
                    size={200}
                    thickness={28}
                    withTooltip
                    tooltipDataSource="segment"
                    valueFormatter={(value) => money(value, currency)}
                    pieProps={{
                      onClick: (_: unknown, index: number) => {
                        const slice = donut[index];
                        if (!drilled && slice && slice.key !== "none") setDrill(slice.key);
                      },
                      style: { cursor: drilled ? "default" : "pointer" },
                    }}
                  />
                  <Stack gap={2} w="100%">
                    {donut.map((slice) => (
                      <Group key={slice.key} justify="space-between" wrap="nowrap" gap="xs">
                        <Group gap={6} wrap="nowrap" miw={0}>
                          <span
                            style={{
                              width: 10,
                              height: 10,
                              borderRadius: 2,
                              flexShrink: 0,
                              background: `var(--mantine-color-${slice.color.replace(".", "-")})`,
                            }}
                          />
                          {!drilled && slice.key !== "none" ? (
                            <Anchor
                              component="button"
                              type="button"
                              size="sm"
                              onClick={() => setDrill(slice.key)}
                              truncate
                            >
                              {slice.name}
                            </Anchor>
                          ) : (
                            <Text size="sm" truncate>
                              {slice.name}
                            </Text>
                          )}
                        </Group>
                        <Text size="sm" c="dimmed">
                          {money(slice.value, currency)}
                        </Text>
                      </Group>
                    ))}
                  </Stack>
                </Stack>
              )}
            </Paper>
            <Paper withBorder p="sm">
              <Title order={5} mb="sm">
                {t("reports.perMonth")}
              </Title>
              <BarChart
                textColor="var(--cc-ink)"
                gridColor="var(--mantine-color-gray-3)"
                h={300}
                data={barData}
                dataKey="month"
                type="stacked"
                series={barSeries}
                valueFormatter={(value) => money(value, currency)}
                yAxisProps={{ width: 80 }}
              />
              <ChartLegend items={barSeries} />
            </Paper>
          </SimpleGrid>

          <Table.ScrollContainer minWidth={560}>
            <Table className={styles.spending} verticalSpacing={6} highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>{t("reports.category")}</Table.Th>
                  {report.months.map((month) => (
                    <Table.Th key={month} className={theme.numeric}>
                      {monthShort(month)}
                    </Table.Th>
                  ))}
                  <Table.Th className={theme.numeric}>{t("reports.total")}</Table.Th>
                  <Table.Th className={theme.numeric}>{t("reports.average")}</Table.Th>
                  <Table.Th className={theme.numeric}>{t("reports.share")}</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {groups.flatMap((group) => [
                  <Table.Tr key={group.key} fw={600} bg="var(--mantine-color-gray-1)">
                    <Table.Td title={group.name} fw={600}>
                      {group.name}
                    </Table.Td>
                    <Cells row={group} months={report.months} currency={currency} bold />
                  </Table.Tr>,
                  ...(group.key === "none"
                    ? []
                    : group.categories.map((category) => (
                        <Table.Tr key={category.key}>
                          <Table.Td pl="lg" title={category.name}>
                            {category.name}
                          </Table.Td>
                          <Cells row={category} months={report.months} currency={currency} />
                        </Table.Tr>
                      ))),
                ])}
              </Table.Tbody>
              <Table.Tfoot>
                <Table.Tr>
                  <Table.Th>{t("reports.total")}</Table.Th>
                  {report.total.perMonth.map((value, i) => (
                    <Table.Th key={report.months[i]} className={theme.numeric}>
                      {money(value, currency)}
                    </Table.Th>
                  ))}
                  <Table.Th className={theme.numeric}>
                    {money(report.total.total, currency)}
                  </Table.Th>
                  <Table.Th className={theme.numeric}>
                    {money(report.total.average, currency)}
                  </Table.Th>
                  <Table.Th className={theme.numeric}>
                    {report.total.total > 0 ? percent(10000) : ""}
                  </Table.Th>
                </Table.Tr>
              </Table.Tfoot>
            </Table>
          </Table.ScrollContainer>
        </>
      )}
    </Stack>
  );
}

function Cells({
  row,
  months,
  currency,
  bold,
}: {
  row: Row;
  months: readonly string[];
  currency: string;
  bold?: boolean;
}) {
  const { money, percent } = useChartFormat();
  const weight = bold ? 600 : undefined;
  return (
    <>
      {row.perMonth.map((value, i) => (
        <Table.Td key={months[i]} className={theme.numeric} fw={weight}>
          {value === 0 ? "–" : money(value, currency)}
        </Table.Td>
      ))}
      <Table.Td className={theme.numeric} fw={weight}>
        {money(row.total, currency)}
      </Table.Td>
      <Table.Td className={theme.numeric} fw={weight}>
        {money(row.average, currency)}
      </Table.Td>
      <Table.Td className={theme.numeric} fw={weight}>
        {percent(row.shareBp)}
      </Table.Td>
    </>
  );
}

export function Stat({
  label,
  value,
  negative,
}: {
  label: string;
  value: string;
  negative?: boolean;
}) {
  return (
    <div>
      <Text size="xs" c="dimmed">
        {label}
      </Text>
      <Text size="xl" fw={negative ? 700 : 600}>
        {value}
      </Text>
    </div>
  );
}
