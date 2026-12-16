/** Longest workspace name accepted (server and web agree on it). */
export const MAX_WORKSPACE_NAME_LENGTH = 100;

/** Trims a workspace name and collapses inner whitespace; `null` if nothing is left. */
export function normalizeWorkspaceName(name: string): string | null {
  const normalized = name.trim().replace(/\s+/g, " ");
  return normalized === "" ? null : normalized.slice(0, MAX_WORKSPACE_NAME_LENGTH);
}
