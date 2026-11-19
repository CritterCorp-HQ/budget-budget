/**
 * Transaction tags: the colour palette, hex handling and readable text colours. Tags have no
 * effect on the budget (docs/domain/data-model.md#tags); this is only presentation and validation.
 */

/** The 12 Mantine theme colours at shade 6, as `#rrggbb`. */
export const TAG_COLORS = [
  "#fa5252", // red
  "#e64980", // pink
  "#be4bdb", // grape
  "#7950f2", // violet
  "#4c6ef5", // indigo
  "#228be6", // blue
  "#15aabf", // cyan
  "#12b886", // teal
  "#40c057", // green
  "#82c91e", // lime
  "#fab005", // yellow
  "#fd7e14", // orange
] as const;

export const TAG_NAME_MAX_LENGTH = 40;

/** A colour as stored: lower-case `#rrggbb`. */
export const TAG_COLOR_PATTERN = /^#[0-9a-f]{6}$/;

/** A random palette colour; `random` returns a number in [0, 1) like `Math.random`. */
export function randomTagColor(random: () => number = Math.random): string {
  const index = Math.min(TAG_COLORS.length - 1, Math.floor(random() * TAG_COLORS.length));
  return TAG_COLORS[index] as string;
}

/** `#RRGGBB` (any case) as stored form, or `null` when it is not a six-digit hex colour. */
export function normalizeTagColor(value: string): string | null {
  const color = value.trim().toLowerCase();
  return TAG_COLOR_PATTERN.test(color) ? color : null;
}

/**
 * Whether black or white text reads better on the colour: perceived brightness (YIQ weights),
 * with the threshold a bit above the middle so that saturated mid-tones like red, green or teal
 * keep white text, as in Mantine's own filled badges.
 */
export function tagTextColor(color: string): "#000000" | "#ffffff" {
  const hex = normalizeTagColor(color);
  if (!hex) return "#ffffff";
  const channel = (offset: number) => Number.parseInt(hex.slice(offset, offset + 2), 16);
  const brightness = (299 * channel(1) + 587 * channel(3) + 114 * channel(5)) / 1000;
  return brightness >= 150 ? "#000000" : "#ffffff";
}
