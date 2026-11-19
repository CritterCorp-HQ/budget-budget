# 0026 — CSRF protection: state-changing requests only from the app's own origin

- **Status:** Accepted
- **Date:** 2026-11-19 (verified against better-auth 1.7.22, Hono 4.13)

## Context

The session cookie is `SameSite=Lax` (better-auth's default). That separates _sites_, not
_origins_: `evil.example.com` and `budget.example.com` are the same site, and self-hosted
installations typically share a parent domain with many other services. A compromised or
XSS-prone sibling can make the logged-in user's browser send a plain `<form method=post>` with the
cookie to routes that take no body (`POST /api/admin/users/:id/disable`,
`DELETE /api/account/sessions/:id`, …). Plain HTTP on a LAN weakens cookie scoping further.

better-auth checks `Origin` against its trusted origins, but only for its own endpoints, and only
when the request carries a cookie. Our routes had no check at all.

## Decision

One middleware (`lib/csrf.ts`) in front of **everything** under `/api/*` (also paths that don't
exist, so a route mounted later cannot forget it). For every method except `GET`, `HEAD` and
`OPTIONS` (deny by default):

1. `Origin` present → must be exactly the origin of `APP_URL` (scheme, host, port). `Origin: null`,
   an empty or unparsable value, a sibling subdomain or another port are refused.
2. `Sec-Fetch-Site` present → must be `same-origin` (`same-site`, `cross-site`, `none` refused),
   also when `Origin` matched. This matters in development: the Vite proxy rewrites `Origin` to
   `APP_URL`, but the browser's `Sec-Fetch-Site` still tells a foreign page apart.
3. Neither header but `Referer` present → its origin must be `APP_URL`'s.
4. **None of the three → allowed.** The Fetch standard has browsers send `Origin` on every request
   that is not a `GET`/`HEAD`, same-origin ones included (`null` when they hide it). A
   state-changing request without it is therefore not a browser acting for a logged-in victim but
   curl, a script or a server, which has no victim cookie to abuse: the caller must already hold
   the credentials. There is no exemption beyond this: no path, no method, no IP range.
5. `Content-Type`: a request that declares one must declare `application/json` (also `+json`),
   and one with a body must declare it. Otherwise 415. A browser form always sends a form content
   type, even without fields, so it can never reach a route this way; cross-origin JSON needs a
   CORS preflight that the API never grants. The web app only sends JSON. A future upload route
   (multipart) has to be added to this rule explicitly, with its own CSRF reasoning.

A rejection answers `403 {"error":"forbidden_origin"}` and is logged once per distinct value
(at most 20 per process) with the offending value, the expected origin and a hint that `APP_URL`
may be wrong; the startup log states the accepted origin.

`GET` is not checked: the Enable Banking redirect (`/api/bank/callback`) is a cross-site
top-level GET. It changes state only with the unguessable `state` value created for the logged-in
user's authorization, so a forged link does nothing.

Not chosen: Hono's `csrf()` (only looks at form content types, so JSON and body-less requests
pass), a double-submit or synchronizer token (more moving parts in the web client and for curl-based
admin tooling, no gain over the origin check for a same-origin SPA), `SameSite=Strict` (breaks the
bank redirect: the cookie would be missing on the return trip).

## Consequences

- **A wrong `APP_URL` now breaks all writes**, not only sign-in: the app loads and reads, but every
  POST/PUT/PATCH/DELETE answers 403. The log line and the deployment docs say so. Reverse proxies
  must pass `Origin` untouched (they do by default).
- Requests that carry no browser headers (e2e scripts, the updater flow, `curl`) keep working
  unchanged.
- Residual: an attacker who can run script **on the app's own origin** (XSS) is out of scope here;
  a browser or extension that strips both `Origin` and `Sec-Fetch-Site` from a POST (rule 4)
  defeats the check, but also needs a victim to use such a client; same-site `GET`s are not
  protected (none changes state without a secret).
