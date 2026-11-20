import { Progress, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { TargetView } from "./targets.ts";

/**
 * A category's target: a thin progress bar and "benötigt: X" below it when
 * something is missing.
 */
export function TargetIndicator({ target, money }: { target: TargetView; money: string }) {
  const { t } = useTranslation();
  return (
    <div data-testid="target-indicator">
      {target.progress !== null && (
        <Progress
          size={4}
          mt={2}
          radius="xl"
          value={target.progress * 100}
          color={target.used ? "teal.9" : target.funded ? "teal" : "blue"}
          aria-label={t("targets.progress", { percent: Math.round(target.progress * 100) })}
        />
      )}
      {target.used && (
        <Text size="xs" c="dimmed">
          {t("targets.used")}
        </Text>
      )}
      {target.needed > 0 && (
        <Text size="xs" c="dimmed">
          {t("targets.needed", { amount: money })}
        </Text>
      )}
    </div>
  );
}
