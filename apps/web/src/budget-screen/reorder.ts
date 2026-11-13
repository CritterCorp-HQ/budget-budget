/** Pure helpers for reordering groups and categories (drag and drop, optimistic cache edits). */

export interface Layout {
  /** Group ids in order. */
  groups: string[];
  /** Category ids per group id, hidden categories included. */
  categories: Record<string, string[]>;
}

interface Listing {
  groups: { id: string; sortOrder: number; categories: { id: string; sortOrder: number }[] }[];
}

export function layoutOf(list: Listing): Layout {
  return {
    groups: list.groups.map((g) => g.id),
    categories: Object.fromEntries(list.groups.map((g) => [g.id, g.categories.map((c) => c.id)])),
  };
}

/** The group that holds the category, or the id itself if it is a group. */
export function containerOf(layout: Layout, id: string): string | undefined {
  if (layout.groups.includes(id)) return id;
  return layout.groups.find((g) => layout.categories[g]?.includes(id));
}

export function arrayMove<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  const [item] = next.splice(from, 1);
  if (item !== undefined) next.splice(to, 0, item);
  return next;
}

export const sameLayout = (a: Layout, b: Layout) => JSON.stringify(a) === JSON.stringify(b);

/** Rearranges a listing to `layout` (unknown ids are ignored). */
export function applyLayout<T extends Listing>(list: T, layout: Layout): T {
  const groupById = new Map(list.groups.map((g) => [g.id, g]));
  const categoryById = new Map(list.groups.flatMap((g) => g.categories.map((c) => [c.id, c])));
  const groups = layout.groups.flatMap((groupId, groupIndex) => {
    const group = groupById.get(groupId);
    if (!group) return [];
    const categories = (layout.categories[groupId] ?? []).flatMap((id, index) => {
      const category = categoryById.get(id);
      return category ? [{ ...category, sortOrder: index }] : [];
    });
    return [{ ...group, sortOrder: groupIndex, categories }];
  });
  return { ...list, groups };
}

/**
 * While dragging a category over another group: moves it there, next to `overId` (a category,
 * `below` says whether to go after it) or, over the group itself, to the edge it was approached
 * from (start when coming from a group above, end from below).
 */
export function moveToContainer(
  layout: Layout,
  activeId: string,
  overId: string,
  below: boolean,
): Layout {
  const from = containerOf(layout, activeId);
  const to = containerOf(layout, overId);
  if (!from || !to || from === to) return layout;
  const source = (layout.categories[from] ?? []).filter((id) => id !== activeId);
  const target = [...(layout.categories[to] ?? [])];
  let index: number;
  if (overId === to) {
    index = layout.groups.indexOf(from) < layout.groups.indexOf(to) ? 0 : target.length;
  } else {
    index = target.indexOf(overId) + (below ? 1 : 0);
  }
  target.splice(index, 0, activeId);
  return { ...layout, categories: { ...layout.categories, [from]: source, [to]: target } };
}
