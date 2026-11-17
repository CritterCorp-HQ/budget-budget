import { Progress, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { TargetView } from "./targets.ts";

/**
 * A category's target: a one-line description, a thin progress bar and "benötigt: X" below it when
 * something is missing.
 */
export function TargetIndicator({
  target,
  money,
  summary,
}: {
  target: TargetView;
  money: string;
  /** One-line description of the target ("150,31 € / Quartal"). */
  summary: string;
}) {
  const { t } = useTranslation();
  return (
    <div data-testid="target-indicator">
      <Text size="xs" c="dimmed" data-testid="target-summary">
        {summary}
      </Text>
      {target.progress !== null && (
        <Progress
          size={4}
          mt={2}
          radius="xl"
          value={target.progress * 100}
          color={target.funded ? "teal" : "blue"}
          aria-label={t("targets.progress", { percent: Math.round(target.progress * 100) })}
        />
      )}
      {target.needed > 0 && (
        <Text size="xs" c="dimmed">
          {t("targets.needed", { amount: money })}
        </Text>
      )}
    </div>
  );
}
