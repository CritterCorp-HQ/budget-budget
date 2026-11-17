/**
 * Category icons (docs/domain/budgeting.md#category-icons): a category may carry a single emoji
 * that is shown in front of its name. Pure helpers to validate one and to split a leading emoji
 * off a name (YNAB users typically wrote the emoji into the name).
 */

/** One grapheme cluster, so ZWJ sequences, skin tones, flags and keycaps count as one. */
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// Emoji made of pictographs (incl. ZWJ sequences, skin tones, variation selectors, tag sequences).
const PICTOGRAPHIC = /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|‍|️|[\u{E0020}-\u{E007F}])+$/u;
const FLAG = /^\p{Regional_Indicator}{2}$/u;
const KEYCAP = /^[0-9#*]️?⃣$/u;
// Typographic symbols that Unicode counts as pictographs but that appear in ordinary names.
const PLAIN_SYMBOLS = new Set(["©", "®", "™"]);

/** Longest accepted icon in UTF-16 code units (the longest ZWJ family sequences are ~11). */
export const MAX_ICON_LENGTH = 32;

function isEmojiGrapheme(grapheme: string): boolean {
  if (PLAIN_SYMBOLS.has(grapheme.replace(/️$/u, ""))) return false;
  return PICTOGRAPHIC.test(grapheme) || FLAG.test(grapheme) || KEYCAP.test(grapheme);
}

/** Whether `value` is exactly one emoji (one grapheme cluster, no surrounding text). */
export function isCategoryIcon(value: string): boolean {
  if (value.length === 0 || value.length > MAX_ICON_LENGTH) return false;
  const graphemes = [...segmenter.segment(value)];
  return graphemes.length === 1 && isEmojiGrapheme(value);
}

/**
 * Splits an emoji off the start of `name` ("🏠 Miete" → icon "🏠", name "Miete"). Null when the
 * name doesn't start with an emoji, or nothing else would remain of it.
 */
export function splitLeadingEmoji(name: string): { icon: string; name: string } | null {
  const trimmed = name.trimStart();
  const first = segmenter.segment(trimmed)[Symbol.iterator]().next().value;
  if (!first || first.segment.length > MAX_ICON_LENGTH || !isEmojiGrapheme(first.segment)) {
    return null;
  }
  const rest = trimmed.slice(first.segment.length).trim();
  if (rest.length === 0) return null;
  return { icon: first.segment, name: rest };
}

/** "🏠 Miete", or just the name for a category without an icon. */
export function categoryLabel(category: { name: string; icon?: string | null }): string {
  return category.icon ? `${category.icon} ${category.name}` : category.name;
}

/**
 * The categories whose name starts with an emoji and that have no icon yet, with the icon and the
 * name to store instead. Categories that already have an icon are left alone.
 */
export function iconsFromNames<C extends { id: string; name: string; icon?: string | null }>(
  categories: readonly C[],
): { id: string; icon: string; name: string }[] {
  const changes: { id: string; icon: string; name: string }[] = [];
  for (const category of categories) {
    if (category.icon) continue;
    const split = splitLeadingEmoji(category.name);
    if (split) changes.push({ id: category.id, ...split });
  }
  return changes;
}
