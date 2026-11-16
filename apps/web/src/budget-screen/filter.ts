/** Filtering the budget screen's categories (docs/domain/budgeting.md#budget-screen-layout). */

export const CATEGORY_FILTERS = [
  "all",
  "shortfall",
  "overspent",
  "underfunded",
  "available",
] as const;
export type CategoryFilter = (typeof CATEGORY_FILTERS)[number];

/** The URL values of the filters; "all" is the default and not stored in the URL. */
export function parseFilterParam(value: unknown): CategoryFilter | undefined {
  return typeof value === "string" && value !== "all"
    ? CATEGORY_FILTERS.find((f) => f === value)
    : undefined;
}

/** The part of a month's category row the filters look at. */
export type FilterRow = { available: number; target?: { needed: number } | null };

const overspent = (row: FilterRow) => row.available < 0;
const underfunded = (row: FilterRow) => (row.target?.needed ?? 0) > 0;

/**
 * Whether a category passes the filter: overspent (available < 0), underfunded (its target still
 * needs money this month), shortfall (either of the two) or available (money left to spend).
 */
export function matchesFilter(filter: CategoryFilter, row: FilterRow | undefined): boolean {
  if (filter === "all") return true;
  if (!row) return false;
  switch (filter) {
    case "overspent":
      return overspent(row);
    case "underfunded":
      return underfunded(row);
    case "shortfall":
      return overspent(row) || underfunded(row);
    case "available":
      return row.available > 0;
  }
}

type FilterableGroup = { hidden?: boolean; categories: { id: string; hidden?: boolean }[] };

/**
 * Keeps the categories that pass the filter (hidden groups and categories only with `showHidden`)
 * and drops groups without any. Without a filter the groups are returned as they are.
 */
export function filterGroups<G extends FilterableGroup>(
  groups: G[],
  filter: CategoryFilter,
  rows: Record<string, FilterRow | undefined>,
  showHidden: boolean,
): G[] {
  if (filter === "all") return groups;
  const result: G[] = [];
  for (const group of groups) {
    if (group.hidden && !showHidden) continue;
    const categories = group.categories.filter(
      (c) => (showHidden || !c.hidden) && matchesFilter(filter, rows[c.id]),
    );
    if (categories.length > 0) result.push({ ...group, categories });
  }
  return result;
}

/** How many categories the groups hold. */
export const countCategories = (groups: FilterableGroup[]) =>
  groups.reduce((sum, g) => sum + g.categories.length, 0);
