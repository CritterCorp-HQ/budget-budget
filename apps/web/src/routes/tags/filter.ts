/** The tag filter of the register lives in the URL as `?tags=<id>,<id>` (a comma-separated string). */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TAGS = 50;

/** The tag ids of a `tags` search parameter; anything that is not an id is dropped. */
export function parseTagsParam(value: unknown): string[] {
  if (typeof value !== "string") return [];
  const ids = value
    .split(",")
    .map((id) => id.trim().toLowerCase())
    .filter((id) => UUID.test(id));
  return [...new Set(ids)].slice(0, MAX_TAGS);
}

/** The `tags` search parameter for the ids, or `undefined` (no filter) for none. */
export function tagsParam(ids: readonly string[]): string | undefined {
  return ids.length > 0 ? ids.join(",") : undefined;
}
