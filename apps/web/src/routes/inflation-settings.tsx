/**
 * The budget's inflation settings, on the budget settings page: the expected rate the investment
 * screen converts its projection with, and the region whose price index past values are compared
 * with. Owners and editors change them.
 */
import { INFLATION_AGGREGATES, type MonthKey } from "@budget-budget/core";
import {
  Alert,
  Anchor,
  Button,
  Card,
  Group,
  Select,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { budgetSettingsQuery } from "../budget-settings.ts";
import { useFormat } from "../i18n/format.ts";
import { parsePercentInput, rateDisplayText, rateInputText } from "./accounts/loan/percent.ts";
import { datasetUrl, useRegionName } from "./inflation-region.ts";

const NONE = "none";

export function InflationSettings({ workspaceId }: { workspaceId: string }) {
  const { t } = useTranslation();
  const { locale, month } = useFormat();
  const regionName = useRegionName();
  const queryClient = useQueryClient();
  const settings = useQuery(budgetSettingsQuery(workspaceId));
  const [text, setText] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const options = useQuery({
    queryKey: ["workspaces", workspaceId, "inflation"],
    queryFn: async () => {
      const res = await api.workspaces[":workspaceId"].inflation.$get({ param: { workspaceId } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    // The list of countries and the chosen series arrive in the background.
    // Not for ever: the source may be unreachable.
    refetchInterval: (query) =>
      query.state.dataUpdateCount < 20 &&
      (query.state.data?.countriesLoading || query.state.data?.status === "loading")
        ? 3000
        : false,
  });

  const save = useMutation({
    mutationFn: async (change: { expectedInflation?: number; region?: string | null }) => {
      const res = await api.workspaces[":workspaceId"]["budget-settings"].inflation.$patch({
        param: { workspaceId },
        json: change,
      });
      if (!res.ok) throw new Error(t("inflation.failed"));
    },
    onSuccess: async () => {
      // The investment screens carry the rate and the index too.
      await queryClient.invalidateQueries({ queryKey: ["workspaces", workspaceId] });
      setText(null);
    },
  });

  const data = options.data;
  const regions = useMemo(() => {
    const collator = new Intl.Collator(locale);
    const countries = (data?.countries ?? []).map((c) => c.code);
    // The stored choice stays listed, also when its series has stopped.
    const chosen = data?.region;
    if (
      chosen &&
      !countries.includes(chosen) &&
      !chosen.startsWith("U") &&
      !chosen.startsWith("G")
    ) {
      countries.push(chosen);
    }
    const item = (code: string) => ({ value: code, label: regionName(code) });
    return [
      { value: NONE, label: t("inflation.none") },
      { group: t("inflation.aggregates"), items: INFLATION_AGGREGATES.map(item) },
      {
        group: t("inflation.countries"),
        items: countries.map(item).sort((a, b) => collator.compare(a.label, b.label)),
      },
    ];
  }, [data, locale, regionName, t]);

  if (!settings.data) return null;
  const stored = rateInputText(settings.data.expectedInflation, locale);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    let rate: number;
    try {
      rate = parsePercentInput(text ?? stored, locale);
    } catch {
      setInvalid(true);
      return;
    }
    save.mutate({ expectedInflation: rate });
  };

  return (
    <Card withBorder padding="lg">
      <form onSubmit={submit}>
        <Stack gap="sm">
          <Title order={4}>{t("inflation.title")}</Title>
          <Text size="sm" c="dimmed">
            {t("inflation.intro")}
          </Text>
          <Group align="flex-start">
            <TextInput
              label={t("inflation.expected")}
              inputMode="decimal"
              autoComplete="off"
              rightSection={<Text size="sm">%</Text>}
              error={invalid ? t("inflation.invalid") : undefined}
              value={text ?? stored}
              onChange={(e) => {
                setInvalid(false);
                save.reset();
                setText(e.currentTarget.value);
              }}
              style={{ flex: 1 }}
            />
          </Group>
          {data?.suggestions.length ? (
            <Group gap="xs">
              {data.suggestions.map((suggestion) => (
                <Button
                  key={suggestion.months}
                  variant="default"
                  size="xs"
                  disabled={suggestion.rate < 0 || suggestion.rate > 100_000_000}
                  onClick={() => {
                    setText(null);
                    setInvalid(false);
                    save.mutate({ expectedInflation: suggestion.rate });
                  }}
                >
                  {t(suggestion.months === 12 ? "inflation.average12" : "inflation.average120", {
                    month: month(data.latestMonth as MonthKey),
                    rate: rateDisplayText(suggestion.rate, locale),
                  })}
                </Button>
              ))}
            </Group>
          ) : null}
          {save.isError && (
            <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
              {save.error.message}
            </Alert>
          )}
          <Group>
            <Button type="submit" loading={save.isPending}>
              {t("workspace.save")}
            </Button>
          </Group>
          {data && !data.choosable && (
            <Text size="sm" c="dimmed">
              {t("inflation.fetchingOff")}
            </Text>
          )}
          {data?.choosable && (
            <>
              <Select
                label={t("inflation.region")}
                description={t("inflation.regionHint")}
                searchable
                allowDeselect={false}
                data={regions}
                value={data.region ?? NONE}
                onChange={(value) =>
                  value && save.mutate({ region: value === NONE ? null : value })
                }
              />
              {data.countriesLoading && (
                <Text size="xs" c="dimmed">
                  {t("inflation.countriesLoading")}
                </Text>
              )}
              {data.status === "outdated" && data.latestMonth && (
                <Alert color="warning" icon={<IconAlertTriangle size={16} />}>
                  {t("inflation.outdated", { month: month(data.latestMonth as MonthKey) })}
                </Alert>
              )}
              {data.purchasingPowerTargets > 0 && (
                <Text size="xs" c="dimmed">
                  {t("inflation.targetsNote")}
                </Text>
              )}
              <Text size="xs" c="dimmed">
                {t("inflation.source")}{" "}
                <Anchor
                  href={datasetUrl(data.region ?? "DEU")}
                  target="_blank"
                  rel="noreferrer"
                  size="xs"
                >
                  {t("inflation.dataset")}
                </Anchor>
              </Text>
            </>
          )}
        </Stack>
      </form>
    </Card>
  );
}
