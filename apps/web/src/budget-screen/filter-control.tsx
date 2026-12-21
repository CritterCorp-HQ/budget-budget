import { Group, ScrollArea, SegmentedControl, Select, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import css from "./budget.module.css";
import { CATEGORY_FILTERS, type CategoryFilter } from "./filter.ts";

/**
 * Chooses which categories the budget table shows: a segmented control on wide screens, a select
 * on narrow ones. With a filter active it also tells how many categories match.
 */
export function FilterControl({
  value,
  onChange,
  mobile,
  matches,
}: {
  value: CategoryFilter;
  onChange: (value: CategoryFilter) => void;
  mobile: boolean;
  /** Number of categories the active filter lets through. */
  matches: number;
}) {
  const { t } = useTranslation();
  const data = CATEGORY_FILTERS.map((f) => ({ value: f, label: t(`budgetScreen.filter.${f}`) }));
  return (
    <Group gap="sm" wrap="nowrap" data-testid="category-filter">
      {mobile ? (
        <Select
          size="xs"
          aria-label={t("budgetScreen.filter.label")}
          data={data}
          value={value}
          allowDeselect={false}
          onChange={(next) => next && onChange(next as CategoryFilter)}
          comboboxProps={{ withinPortal: true }}
          variant="quiet"
          className={css.name}
        />
      ) : (
        <ScrollArea type="never">
          <SegmentedControl
            size="xs"
            aria-label={t("budgetScreen.filter.label")}
            data={data}
            value={value}
            onChange={(next) => onChange(next as CategoryFilter)}
          />
        </ScrollArea>
      )}
      {value !== "all" && (
        <Text size="xs" c="dimmed" aria-live="polite">
          {t("budgetScreen.filter.matches", { count: matches })}
        </Text>
      )}
    </Group>
  );
}
