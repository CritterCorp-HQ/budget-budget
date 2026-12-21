import { Progress, Text } from "@mantine/core";
import { IconTarget } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import css from "./budget.module.css";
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
          color={target.funded ? "success" : "warning"}
          // Used up (reached, nothing left): the same bar, faded, so it stops drawing the eye.
          styles={{ section: target.used ? { opacity: 0.3 } : {} }}
          aria-label={t("targets.progress", { percent: Math.round(target.progress * 100) })}
        />
      )}
      {target.needed > 0 && (
        <Text size="xs" className={css.needed}>
          <IconTarget size={13} />
          {t("targets.needed", { amount: money })}
        </Text>
      )}
    </div>
  );
}
