import { useState } from "react";

/**
 * A per-browser choice kept in `localStorage` (the viewer's last pick, never shared). Storage may
 * be unavailable or hold something unexpected: then `fallback` applies and the choice lasts until
 * the page is closed. `fallback` may change while nothing was chosen yet.
 */
export function useStoredChoice<T extends string>(
  key: string,
  allowed: readonly T[],
  fallback: T,
): readonly [T, (value: T) => void, boolean] {
  const [chosen, setChosen] = useState<T | null>(() => {
    try {
      const stored = localStorage.getItem(key);
      return allowed.find((value) => value === stored) ?? null;
    } catch {
      return null;
    }
  });
  const set = (value: T) => {
    setChosen(value);
    try {
      localStorage.setItem(key, value);
    } catch {
      // Not persisted; the choice still applies until the page is closed.
    }
  };
  return [chosen ?? fallback, set, chosen !== null] as const;
}
