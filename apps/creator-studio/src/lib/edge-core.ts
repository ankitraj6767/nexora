/**
 * What the BFF tells the API about the person behind a request.
 *
 * Every API call from this app is made by the Next.js server, so the API's TCP peer is this server and
 * not the user. Without these headers every web user shared one address — one `signup.ip` bucket of three
 * per hour for the whole web app, one `login.ip` bucket, one `/24`. The API honours the asserted address
 * only alongside `X-Nexora-Edge-Secret` (see `TrustedClientAddressFilter`), so nobody talking to the API
 * directly can choose their own bucket.
 *
 * A copy of `apps/web/src/lib/edge-core.ts` — keep the two identical. Duplicated rather than shared
 * because the apps share no runtime package yet, and this is small enough that a package would cost more.
 *
 * Pure and runtime-agnostic so `middleware.ts` (edge runtime, no `next/headers`) and `lib/api.ts` share
 * one definition.
 */

export const DEVICE_COOKIE = 'nx_did';

/** Chrome caps cookie lifetime at 400 days; asking for more is silently truncated. */
export const DEVICE_MAX_AGE_SECONDS = 60 * 60 * 24 * 400;

/** Matches the API's `SAFE_DEVICE_ID`, so a value that fails here would be dropped there too. */
const SAFE_DEVICE_ID = /^[A-Za-z0-9_.:-]{8,128}$/;

/** The local-only default the API's `local` profile also uses. Never valid in staging or production. */
const LOCAL_SECRET = 'nexora_edge_bff_secret_local_only';

function sharedSecret(): string | undefined {
  const configured = process.env.NEXORA_EDGE_BFF_SHARED_SECRET;
  if (configured) {
    return configured;
  }
  // Only a development server gets the local default. A production build with the variable unset sends
  // no secret, so the API meters it as one address — degraded, loud in the API's logs, never spoofable.
  return process.env.NODE_ENV === 'development' ? LOCAL_SECRET : undefined;
}

/**
 * The end user's address, from the proxy chain in front of this server.
 *
 * `NEXORA_CLIENT_IP_HOPS` is the number of trusted proxies that append to `X-Forwarded-For` (default 1:
 * the nearest one, or Next's own server in development). The address is read that many entries from the
 * **right**, because everything to the left of the trusted hops was written by the client and can say
 * anything. `x-real-ip` is used only when there is no forwarded chain at all.
 */
export function clientAddress(headers: Headers): string | undefined {
  const forwarded = headers.get('x-forwarded-for');
  if (forwarded) {
    const chain = forwarded
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry !== '');
    const hops = Math.max(1, Number.parseInt(process.env.NEXORA_CLIENT_IP_HOPS ?? '1', 10) || 1);
    const candidate = chain[chain.length - hops] ?? chain[0];
    if (candidate) {
      return candidate;
    }
  }
  return headers.get('x-real-ip')?.trim() ?? undefined;
}

export function validDeviceId(value: string | undefined): string | undefined {
  return value && SAFE_DEVICE_ID.test(value) ? value : undefined;
}

/** Headers to add to an API call made on behalf of the request described by `incoming`. */
export function edgeHeadersFrom(
  incoming: Headers,
  deviceId: string | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  const device = validDeviceId(deviceId);
  if (device) {
    out['X-Nexora-Device-Id'] = device;
  }

  const secret = sharedSecret();
  if (!secret) {
    return out;
  }
  const address = clientAddress(incoming);
  if (address) {
    out['X-Nexora-Edge-Secret'] = secret;
    out['X-Nexora-Client-Ip'] = address;
    const userAgent = incoming.get('user-agent');
    if (userAgent) {
      out['X-Nexora-Client-User-Agent'] = userAgent.slice(0, 500);
    }
  }
  return out;
}
