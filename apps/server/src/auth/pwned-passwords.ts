/**
 * Breached-password check against Have I Been Pwned's range API (ADR 0022). Only the first five
 * hex characters of the password's SHA-1 leave the server (k-anonymity); the answer is a list of
 * hash suffixes that is searched locally. The check **fails open**: if the service can't be
 * reached, the password is accepted rather than locking people out of signing up.
 */
import { createHash } from "node:crypto";

const RANGE_URL = "https://api.pwnedpasswords.com/range/";
const TIMEOUT_MS = 3000;

/** True if the password is known to be breached; false if it isn't or the check couldn't run. */
export async function isBreachedPassword(
  password: string,
  fetchFn: typeof globalThis.fetch,
  onError?: (error: unknown) => void,
): Promise<boolean> {
  const hash = createHash("sha1").update(password).digest("hex").toUpperCase();
  const prefix = hash.slice(0, 5);
  const suffix = hash.slice(5);
  try {
    const res = await fetchFn(`${RANGE_URL}${prefix}`, {
      // Padding hides how many real entries the answer holds; padded rows have a count of 0.
      headers: { "Add-Padding": "true" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    for (const line of (await res.text()).split(/\r?\n/)) {
      const [candidate, count] = line.trim().split(":");
      if (candidate?.toUpperCase() === suffix) return Number(count) > 0;
    }
    return false;
  } catch (error) {
    onError?.(error);
    return false;
  }
}
