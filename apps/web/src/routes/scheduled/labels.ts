import { useTranslation } from "react-i18next";
import type { Frequency } from "./frequency.ts";

/** "Monatlich", "Alle 3 Monate", "Einmalig". */
export function useFrequencyLabel() {
  const { t } = useTranslation();
  return (frequency: Frequency | null) => {
    if (!frequency || frequency.unit === "once") return t("scheduled.once");
    return t(`scheduled.frequency.${frequency.unit}`, { count: frequency.interval });
  };
}
