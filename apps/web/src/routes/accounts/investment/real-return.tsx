/**
 * The historical return above inflation, below the historical return: "real 3,1 % · Inflation
 * 2,4 % (Deutschland)", or why there is none (docs/domain/investments.md#inflation).
 */
import type { MonthKey } from "@budget-budget/core";
import { ActionIcon, Anchor, Button, Group, Popover, Stack, Text } from "@mantine/core";
import { IconInfoCircle } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useFormat } from "../../../i18n/format.ts";
import { datasetUrl, useRegionName } from "../../inflation-region.ts";
import { type InvestmentView, useRetryInflation } from "./queries.ts";

export function RealReturn({
  workspaceId,
  accountId,
  view,
  canEdit,
}: {
  workspaceId: string;
  accountId: string;
  view: InvestmentView;
  canEdit: boolean;
}) {
  const { t } = useTranslation();
  const { locale, month } = useFormat();
  const regionName = useRegionName();
  const retry = useRetryInflation(workspaceId, accountId);
  const { inflation, realReturn } = view;
  const percent = (rate: number) =>
    new Intl.NumberFormat(locale, {
      style: "percent",
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }).format(rate / 100_000_000);
  const until = inflation.latestMonth ? month(inflation.latestMonth as MonthKey) : "";

  if (!inflation.region) {
    return canEdit ? (
      <Anchor
        renderRoot={(props) => (
          <Link {...props} to="/workspaces/$workspaceId/settings" params={{ workspaceId }} />
        )}
        size="xs"
      >
        {t("investment.real.chooseRegion")}
      </Anchor>
    ) : null;
  }
  if (inflation.status === "failed") {
    return (
      <Group gap="xs">
        <Text size="xs" c="dimmed">
          {t("investment.real.failed")}
        </Text>
        {canEdit && (
          <Button
            size="compact-xs"
            variant="default"
            loading={retry.isPending}
            onClick={() => retry.mutate()}
          >
            {t("investment.real.retry")}
          </Button>
        )}
      </Group>
    );
  }
  const reason =
    inflation.status === "loading"
      ? t("investment.real.loading")
      : inflation.status === "disabled"
        ? t("investment.real.disabled")
        : inflation.status === "outdated"
          ? t("investment.real.outdated", { month: until })
          : inflation.olderThanData && inflation.dataStart
            ? t("investment.real.dataFrom", { month: month(inflation.dataStart as MonthKey) })
            : null;
  if (reason) {
    return (
      <Text size="xs" c="dimmed">
        {reason}
      </Text>
    );
  }
  return (
    <Stack gap={0}>
      {realReturn && (
        <Group gap={4} wrap="nowrap">
          <Text size="xs">
            {t("investment.real.line", {
              real: percent(realReturn.rate),
              inflation: percent(realReturn.inflation),
              region: regionName(inflation.region),
            })}
          </Text>
          <Popover width={280} withArrow shadow="md">
            <Popover.Target>
              <ActionIcon variant="subtle" size="xs" aria-label={t("investment.real.info")}>
                <IconInfoCircle size={14} />
              </ActionIcon>
            </Popover.Target>
            <Popover.Dropdown>
              <Stack gap="xs">
                <Text size="xs">{t("investment.real.weighting")}</Text>
                <Text size="xs">{t("investment.real.current", { month: until })}</Text>
                <Text size="xs">
                  {t("inflation.source")}{" "}
                  <Anchor
                    href={datasetUrl(inflation.region)}
                    target="_blank"
                    rel="noreferrer"
                    size="xs"
                  >
                    {t("inflation.dataset")}
                  </Anchor>
                </Text>
              </Stack>
            </Popover.Dropdown>
          </Popover>
        </Group>
      )}
      {inflation.latestMonth && inflation.latestMonth < view.today.slice(0, 7) && (
        <Text size="xs" c="dimmed">
          {t("investment.real.current", { month: until })}
        </Text>
      )}
    </Stack>
  );
}
