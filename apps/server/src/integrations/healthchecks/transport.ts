/**
 * The network side of pinging: DNS resolution and the HTTP request, both injectable so that
 * everything above is tested without network (docs/integrations/healthchecks.md#ssrf-protection).
 *
 * The request is made with `node:http(s)` and a custom `lookup`: the socket connects to exactly
 * the address the hook returned after validating it, so there is no window between "check" and
 * "connect" in which DNS can change (rebinding). `fetch` is not used because Node does not expose
 * a way to hook its connection step without an extra dependency.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";
import { isAddressAllowed, type PingPolicy } from "./network-guard.ts";

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

/** Resolves a host name to *all* of its addresses. */
export type Resolver = (hostname: string) => Promise<ResolvedAddress[]>;

export const systemResolver: Resolver = async (hostname) => {
  const addresses = await dnsLookup(hostname, { all: true, verbatim: true });
  return addresses.map(({ address, family }) => ({ address, family: family === 6 ? 6 : 4 }));
};

export interface PingRequest {
  url: URL;
  body: string | undefined;
  timeoutMs: number;
  /** The only way the transport may turn a host name into an address. */
  lookup: LookupFunction;
}

/** Sends one POST and answers with the status code. Never follows redirects, never reads the body. */
export type PingTransport = (request: PingRequest) => Promise<{ status: number }>;

/** Thrown from the lookup hook when a host name resolves to an address that is not allowed. */
export class AddressNotAllowedError extends Error {
  readonly code = "EADDRNOTALLOWED";
  constructor() {
    super("address not allowed");
    this.name = "AddressNotAllowedError";
  }
}

export function isAddressNotAllowed(error: unknown): boolean {
  for (let current = error, depth = 0; current && depth < 5; depth += 1) {
    if (current instanceof AddressNotAllowedError) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Resolves every address of a host name and checks all of them: a single disallowed address
 * rejects the name (a host that is public for one answer and private for another is exactly what
 * a rebinding attack serves). Returns the validated addresses; throws {@link AddressNotAllowedError}
 * when there are none or any is not allowed. A DNS failure counts as "not allowed" too, so the
 * answer does not tell whether an internal name exists.
 */
export async function resolveAllowed(
  hostname: string,
  resolve: Resolver,
  policy: PingPolicy,
  hostAllowed: boolean,
): Promise<ResolvedAddress[]> {
  let addresses: ResolvedAddress[];
  try {
    addresses = await resolve(hostname);
  } catch {
    throw new AddressNotAllowedError();
  }
  if (
    addresses.length === 0 ||
    !addresses.every(({ address }) => isAddressAllowed(address, policy, hostAllowed))
  ) {
    throw new AddressNotAllowedError();
  }
  return addresses;
}

/**
 * The `lookup` hook for the socket. Not called for IP-address URLs (those are checked up front by
 * `inspectPingUrl`, there is no DNS to race).
 */
export function guardedLookup(
  resolve: Resolver,
  policy: PingPolicy,
  hostAllowed: boolean,
): LookupFunction {
  return (hostname, options, callback) => {
    resolveAllowed(hostname, resolve, policy, hostAllowed).then(
      (addresses) => {
        const wanted = options.family === 4 || options.family === 6 ? options.family : null;
        const usable = wanted ? addresses.filter((a) => a.family === wanted) : addresses;
        const first = usable[0];
        if (!first) return callback(new AddressNotAllowedError(), "", 4);
        if (options.all) {
          // Node's overloads differ per `all`; the runtime shape is what counts.
          return (callback as unknown as (e: null, a: ResolvedAddress[]) => void)(null, usable);
        }
        return callback(null, first.address, first.family);
      },
      (error: unknown) => callback(error as NodeJS.ErrnoException, "", 4),
    );
  };
}

/** The real transport: one fresh connection per ping, status line only, hard deadline. */
export const nodeTransport: PingTransport = ({ url, body, timeoutMs, lookup }) =>
  new Promise((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    const payload = body ?? "";
    const request = client.request(
      url,
      {
        method: "POST",
        lookup,
        // A new agent per request: no keep-alive pool that could reuse a socket opened earlier.
        agent: false,
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "content-length": Buffer.byteLength(payload),
        },
      },
      (response) => {
        // Only the status matters; dropping the socket stops an endless or huge body.
        resolve({ status: response.statusCode ?? 0 });
        response.on("error", () => {});
        response.destroy();
      },
    );
    request.on("error", reject);
    request.end(payload);
  });
