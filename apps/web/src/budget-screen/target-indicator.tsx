import { Progress, Text, useComputedColorScheme } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { TargetView } from "./targets.ts";

/**
 * A category's target: a thin progress bar and "benötigt: X" below it when
 * something is missing.
 */
export function TargetIndicator({ target, money }: { target: TargetView; money: string }) {
  const { t } = useTranslation();
  // Dark needs a lighter "funded" bar than light so that the bar stays visible on the dark track.
  const funded = useComputedColorScheme("light") === "dark" ? "teal.4" : "teal.5";
  return (
    <div data-testid="target-indicator">
      {target.progress !== null && (
        <Progress
          size={4}
          mt={2}
          radius="xl"
          value={target.progress * 100}
          color={target.funded ? funded : "blue"}
          // Used up (reached, nothing left): the same bar, faded, so it stops drawing the eye.
          styles={{ section: target.used ? { opacity: 0.3 } : {} }}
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
