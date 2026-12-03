// Workers fetch transport for Better Auth's CIMD plugin.
//
// Better Auth's CIMD plugin needs a transport that fetches a client's
// metadata document (and discovery-owned resources such as jwks_uri) with
// the security properties of the Node transport in @better-auth/cimd/node:
// resolve the hostname once, reject RFC 6890 special-use addresses, pin the
// approved address for the connection, and refuse redirects. A Cloudflare
// Worker cannot do the DNS half of that — the runtime's fetch has no raw
// socket or DNS API — so this transport enforces everything that *can* be
// enforced at the fetch boundary and documents the rest:
//
//   - redirect: "manual" — 301/302/303/307/308 responses are returned to the
//     caller unfollowed, so the plugin never fetches the redirect target.
//     304 Not Modified passes through untouched, because the plugin
//     revalidates a cached document with If-None-Match.
//   - only https URLs, plus http loopback (localhost / 127.0.0.1 / [::1])
//     for local development.
//   - URLs with embedded credentials are rejected.
//   - IP-literal hosts in private / special-use ranges are rejected
//     (loopback excepted, for local development).
//   - DNS pinning (resolve-once, connect only to the validated address) is
//     NOT achievable from inside a Worker: Cloudflare's own resolver is
//     trusted instead. See DEFENCE.md — this is a known, recorded gap, not
//     a claim that the transport is equivalent to the Node one.

import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function isIPv4(host: string): boolean {
  return /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(host);
}

function ipv4Octets(host: string): number[] {
  return host.split(".").map((part) => Number(part));
}

/** True when an IPv4 literal is loopback (127.0.0.0/8). */
function isLoopbackIPv4(host: string): boolean {
  return isIPv4(host) && ipv4Octets(host)[0] === 127;
}

/**
 * True when an IPv4 literal is in a special-use range that must never be
 * fetched as a metadata document (RFC 6890): private, carrier-grade NAT,
 * link-local, documentation, benchmarking, multicast, reserved, or the
 * unspecified address. Loopback is handled separately.
 */
function isSpecialUseIPv4(host: string): boolean {
  if (!isIPv4(host)) return false;
  const [a, b] = ipv4Octets(host);
  if (a === 0) return true; // 0.0.0.0/8 — "this network"
  if (a === 10) return true; // 10.0.0.0/8 — private
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 — CGNAT
  if (a === 127) return true; // loopback (callers allow it explicitly)
  if (a === 169 && b === 254) return true; // link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 0 && ipv4Octets(host)[2] === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && ipv4Octets(host)[2] === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true; // private
  if (a === 198 && b === 18) return true; // benchmarking 198.18.0.0/15
  if (a === 198 && b === 51 && ipv4Octets(host)[2] === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && ipv4Octets(host)[2] === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast + reserved 224.0.0.0/4, 240.0.0.0/4
  return false;
}

/** True when an IPv6 literal is loopback ([::1]) or otherwise special-use. */
function isSpecialUseIPv6(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "::1") return true; // loopback (callers allow it explicitly)
  if (h === "::") return true; // unspecified
  if (h.startsWith("fe8") || h.startsWith("fe9") || h.startsWith("fea") || h.startsWith("feb")) return true; // link-local fe80::/10
  if (h.startsWith("fc") || h.startsWith("fd")) return true; // unique-local fc00::/7
  if (h.startsWith("ff")) return true; // multicast
  if (h.startsWith("2001:db8")) return true; // documentation
  return false;
}

function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase();
  return (
    h === "localhost" ||
    isLoopbackIPv4(h) ||
    h === "[::1]" ||
    h === "::1"
  );
}

function assertFetchable(url: URL): void {
  if (url.username || url.password) {
    throw new Error(
      "fetchClientMetadataResource: refusing URL with embedded credentials",
    );
  }
  const host = url.hostname.toLowerCase();
  const loopback = isLoopbackHost(host);
  if (url.protocol === "http:" && !loopback) {
    throw new Error(
      "fetchClientMetadataResource: refusing non-HTTPS metadata URL (only http loopback is allowed, for local development)",
    );
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(
      `fetchClientMetadataResource: refusing unsupported scheme ${url.protocol}`,
    );
  }
  if (isIPv4(host)) {
    if (isSpecialUseIPv4(host) && !isLoopbackIPv4(host)) {
      throw new Error(
        `fetchClientMetadataResource: refusing special-use IPv4 host ${host}`,
      );
    }
  } else if (host.includes(":")) {
    // An IPv6 literal (hostname contains colons). Hostnames never do.
    if (isSpecialUseIPv6(host) && !loopback) {
      throw new Error(
        `fetchClientMetadataResource: refusing special-use IPv6 host ${host}`,
      );
    }
  }
  // Plain hostnames cannot be resolved to addresses from inside a Worker,
  // so no DNS check is possible here (see the header comment).
}

/**
 * Build the CIMD fetch transport. `fetchImpl` defaults to the global fetch
 * and is injectable so tests can prove the redirect / 304 behaviour with a
 * stub instead of the network.
 *
 * Redirects are never followed: the 3xx response is returned to the plugin
 * as-is, which treats any non-200/non-304 answer as a failed fetch. A 304
 * passes through so the plugin's If-None-Match revalidation works.
 */
export function createWorkersCimdFetch(
  fetchImpl: typeof fetch = fetch,
): ClientMetadataResourceFetch {
  return async (input, init) => {
    const url =
      input instanceof URL
        ? input
        : new URL(typeof input === "string" ? input : input.url);
    assertFetchable(url);
    const response = await fetchImpl(url, { ...init, redirect: "manual" });
    if (REDIRECT_STATUSES.has(response.status)) {
      // Deliberately NOT followed: return the redirect itself.
      return response;
    }
    return response;
  };
}

/** The transport to hand to cimd() in the auth config. */
export const fetchClientMetadataResource: ClientMetadataResourceFetch =
  createWorkersCimdFetch();
