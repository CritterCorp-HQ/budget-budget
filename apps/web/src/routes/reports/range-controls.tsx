/** Month range picker: presets plus a custom from/to. */
import {
  addMonths,
  type MonthKey,
  monthCount,
  presetRange,
  type ReportPreset,
} from "@budget-budget/core";
import { Group, Select } from "@mantine/core";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { currentMonth } from "../../budget-screen/data.ts";
import { useFormat } from "../../i18n/format.ts";
import type { Range } from "./queries.ts";
import styles from "./reports.module.css";

export type Selection = { preset: ReportPreset | "custom"; range: Range };

export function initialSelection(preset: ReportPreset): Selection {
  return { preset, range: presetRange(preset, currentMonth()) };
}

const MAX_MONTHS = 120;

export function RangeControls({
  value,
  onChange,
  presets,
}: {
  value: Selection;
  onChange: (next: Selection) => void;
  presets: readonly ReportPreset[];
}) {
  const { t } = useTranslation();
  const { month } = useFormat();
  const now = currentMonth();
  // Ten years back, up to the end of next year, so future-dated entries can be looked at too.
  const options = useMemo(() => {
    const first = addMonths(now, -(MAX_MONTHS - 1));
    const list: { value: string; label: string }[] = [];
    for (let m = first; m <= addMonths(now, 12); m = addMonths(m, 1)) {
      list.push({ value: m, label: month(m) });
    }
    return list;
  }, [now, month]);

  const setPreset = (preset: string | null) => {
    if (!preset) return;
    if (preset === "custom") onChange({ preset: "custom", range: value.range });
    else
      onChange({ preset: preset as ReportPreset, range: presetRange(preset as ReportPreset, now) });
  };
  const setFrom = (from: string | null) => {
    if (!from) return;
    const f = from as MonthKey;
    // Keep the range valid: from <= to and at most ten years.
    let to = value.range.to;
    if (to < f) to = f;
    if (monthCount(f, to) > MAX_MONTHS) to = addMonths(f, MAX_MONTHS - 1);
    onChange({ preset: "custom", range: { from: f, to } });
  };
  const setTo = (to: string | null) => {
    if (!to) return;
    const tt = to as MonthKey;
    let from = value.range.from;
    if (from > tt) from = tt;
    if (monthCount(from, tt) > MAX_MONTHS) from = addMonths(tt, -(MAX_MONTHS - 1));
    onChange({ preset: "custom", range: { from, to: tt } });
  };

  return (
    <Group className={styles.range} gap="xs" align="flex-end">
      <Select
        variant="quiet"
        label={t("reports.range")}
        allowDeselect={false}
        value={value.preset}
        onChange={setPreset}
        data={[
          ...presets.map((p) => ({ value: p, label: t(`reports.presets.${p}`) })),
          { value: "custom", label: t("reports.presets.custom") },
        ]}
      />
      <Select
        variant="quiet"
        label={t("reports.from")}
        searchable
        allowDeselect={false}
        value={value.range.from}
        onChange={setFrom}
        data={options}
      />
      <Select
        variant="quiet"
        label={t("reports.to")}
        searchable
        allowDeselect={false}
        value={value.range.to}
        onChange={setTo}
        data={options}
      />
    </Group>
  );
}
