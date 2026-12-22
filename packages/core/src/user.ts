/** Longest display name accepted (server and web agree on it). */
export const MAX_USER_NAME_LENGTH = 100;

// Control characters and the bidirectional overrides and isolates, which can make a name shown
// to other members read differently from what it is.
const FORBIDDEN = /[\p{Cc}‪-‮⁦-⁩]/u;

/**
 * Trims a display name and collapses inner whitespace; `null` if nothing is left, it is longer
 * than {@link MAX_USER_NAME_LENGTH} or contains control characters.
 */
export function normalizeUserName(name: string): string | null {
  const normalized = name.trim().replace(/\s+/g, " ");
  if (normalized === "" || normalized.length > MAX_USER_NAME_LENGTH) return null;
  return FORBIDDEN.test(normalized) ? null : normalized;
}
