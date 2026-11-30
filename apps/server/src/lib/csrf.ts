/**
 * CSRF protection for the whole API (ADR 0026): every request that may change state must come
 * from the app's own origin (`APP_URL`). `SameSite=Lax` alone is not enough, because it only
 * separates *sites*: a sibling subdomain (`evil.example.com` next to `app.example.com`) is
 * same-site and may send the user's cookie with a plain form POST.
 *
 * Rules for every method except GET, HEAD and OPTIONS (deny by default, so an unusual method
 * cannot slip through), applied in this order:
 *
 * 1. `Origin` present: it must equal the app's origin exactly (scheme, host and port). That
 *    includes `Origin: null` (sandboxed frames, some redirects, privacy modes), which is refused.
 * 2. `Sec-Fetch-Site` present: it must be `same-origin`. `same-site`, `cross-site` and anything
 *    else are refused, also when the `Origin` matched (the Vite dev proxy rewrites `Origin`, so
 *    this is what still tells a foreign page apart there).
 * 3. Neither header, but `Referer` present: its origin must equal the app's origin.
 * 4. None of the three: allowed. Per the Fetch standard browsers send `Origin` on every request
 *    that is not a GET or HEAD (cross-origin and same-origin alike; `null` when they hide it),
 *    so a state-changing request without any of these headers is not a browser acting for a
 *    logged-in victim. It is curl, a script or another server, and those only carry a session
 *    cookie the attacker already has: there is nothing to forge.
 *
 * A request that declares a `Content-Type` must declare `application/json`, and one with a body
 * must declare a content type. A page cannot send JSON cross-origin without a CORS preflight
 * (which the API never grants), so this still holds if the checks above were ever bypassed. It
 * also keeps routes that would parse a form or text body out of reach of a plain `<form>`, even
 * an empty one: browsers send `Content-Type: application/x-www-form-urlencoded` (or
 * `text/plain`, `multipart/form-data`) with a form POST that has no fields, which is what
 * `POST /api/admin/users/:id/disable` and the like would otherwise accept. Body-less requests
 * from `fetch` (no content type) are fine.
 *
 * GET stays open on purpose: a redirect back from an external service (OAuth-style callback) is
 * a cross-site top-level GET, and no GET route may change state without a one-time `state` that
 * only the logged-in user holds.
 */
import type { Context, MiddlewareHandler } from "hono";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** At most this many distinct rejections are logged, so a hostile page can't flood the log. */
const MAX_LOGGED = 20;

export interface CsrfLog {
  warn: (object: Record<string, unknown>, message: string) => void;
}

/** The origin of `APP_URL` as browsers serialize it (`https://host[:port]`, no default port). */
export function appOrigin(appUrl: string): string {
  return new URL(appUrl).origin;
}

function originOf(url: string): string | undefined {
  try {
    const { origin } = new URL(url);
    return origin === "null" ? undefined : origin;
  } catch {
    return undefined;
  }
}

function isJson(contentType: string | null): boolean {
  const type = contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
  return type === "application/json" || (type.startsWith("application/") && type.endsWith("+json"));
}

/** Whether the request has a body (`Content-Length` > 0 or a chunked one). */
function hasBody(headers: Headers): boolean {
  const length = headers.get("content-length");
  if (length !== null && length.trim() !== "" && Number(length) !== 0) return true;
  return headers.has("transfer-encoding");
}

export function csrfMiddleware({
  appUrl,
  log,
}: {
  appUrl: string;
  log?: CsrfLog | undefined;
}): MiddlewareHandler {
  const own = appOrigin(appUrl);
  const logged = new Set<string>();

  function reject(c: Context, reason: string, seen: string) {
    const key = `${reason}:${seen}`;
    if (log && !logged.has(key) && logged.size < MAX_LOGGED) {
      logged.add(key);
      log.warn(
        { reason, seen: seen.slice(0, 200), expected: own, method: c.req.method },
        `rejected a state-changing request that does not come from ${own}. If this is your own ` +
          "site opened under that address, APP_URL does not match it (scheme, host and port): " +
          "fix APP_URL.",
      );
    }
    return c.json({ error: "forbidden_origin" as const }, 403);
  }

  return async (c, next) => {
    if (SAFE_METHODS.has(c.req.method)) return next();
    const headers = c.req.raw.headers;

    const origin = headers.get("origin");
    if (origin !== null && origin !== own) return reject(c, "origin", origin);

    const site = headers.get("sec-fetch-site");
    if (site !== null && site !== "same-origin") return reject(c, "sec-fetch-site", site);

    if (origin === null && site === null) {
      const referer = headers.get("referer");
      if (referer !== null && originOf(referer) !== own) return reject(c, "referer", referer);
    }

    const contentType = headers.get("content-type");
    if (contentType === null ? hasBody(headers) : !isJson(contentType)) {
      return c.json({ error: "unsupported_media_type" as const }, 415);
    }
    return next();
  };
}
