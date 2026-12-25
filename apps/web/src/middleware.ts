import { NextResponse, type NextRequest } from 'next/server';
import {
  DEVICE_COOKIE,
  DEVICE_MAX_AGE_SECONDS,
  edgeHeadersFrom,
  validDeviceId,
} from '@/lib/edge-core';
import { readRefreshOutcome, type RefreshOutcome } from '@/lib/refresh-outcome';

/**
 * Token refresh, done here because this is the only place in a page navigation that can write
 * cookies.
 *
 * <h2>Why not in the data layer</h2>
 * `lib/api.ts` refreshes on a 401, which works from a Server Action but cannot work from a Server
 * Component render: Next.js only permits `cookies().set()` in an Action or a Route Handler, and
 * throws otherwise. The failure mode was not a visible error but something considerably worse — the
 * refresh call had already succeeded, so the server had rotated the token family, and the new pair
 * was then discarded because it could not be written. The browser kept a spent refresh token. Every
 * later request failed and the only user-side fix was clearing cookies by hand.
 *
 * Middleware runs before the render and owns the response, so it can persist the rotation. That
 * makes a page navigation with an expired access token succeed rather than bounce to sign-in.
 *
 * <h2>What this deliberately does not do</h2>
 * It does not gate access. It never decides that a request is authenticated, redirects to `/login`,
 * or infers identity from the presence of a cookie. A cookie proves nothing — only the API can say
 * whether a token is valid, revoked, or belongs to a deleted account — so the gate stays in
 * `(app)/layout.tsx` where a real call to `/users/me` backs it. Middleware here does one mechanical
 * job: keep the access cookie fresh.
 */

const ACCESS_COOKIE = 'nx_at';
const REFRESH_COOKIE = 'nx_rt';

const API_BASE = process.env.NEXORA_API_URL ?? 'http://localhost:8080';

/** Refresh this long before the token actually expires, so a slow render cannot land after expiry. */
const EXPIRY_SKEW_SECONDS = 60;

const REFRESH_MAX_AGE_SECONDS = 60 * 60 * 24 * 25;

/** Mirrors `lib/session.ts`. Read per request: `next build` inlines `NODE_ENV` into a constant. */
function cookieSecure(): boolean {
  const explicit = process.env.NEXORA_COOKIE_SECURE;
  if (explicit !== undefined) {
    return explicit !== 'false';
  }
  return process.env.NODE_ENV !== 'development';
}

function cookieOptions() {
  return {
    httpOnly: true,
    secure: cookieSecure(),
    sameSite: 'lax' as const,
    path: '/',
  };
}

/**
 * Reads `exp` from a JWT without verifying the signature.
 *
 * Unverified is correct here and not a shortcut. This is not an authorization decision — it decides
 * only whether to spend a network call on a refresh. A forged token gets rejected by the API on the
 * very next request regardless, so verifying the signature in middleware would add a key-management
 * dependency to the edge in exchange for nothing.
 *
 * @returns expiry in seconds since the epoch, or `null` if the token is unreadable
 */
function readExpiry(token: string): number | null {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) {
    return null;
  }

  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    const payload = JSON.parse(atob(padded)) as { exp?: number };
    return typeof payload.exp === 'number' ? payload.exp : null;
  } catch {
    // Not a JWT, or not base64. Treated as unreadable, which makes the caller refresh — the safe
    // direction, since the alternative is passing a token the API will reject.
    return null;
  }
}

function needsRefresh(accessToken: string | undefined): boolean {
  if (!accessToken) {
    return true;
  }

  const expiry = readExpiry(accessToken);
  if (expiry === null) {
    return true;
  }

  return expiry - EXPIRY_SKEW_SECONDS <= Math.floor(Date.now() / 1000);
}

/**
 * In-flight refreshes, keyed by the token being spent.
 *
 * The refresh token is single-use and rotating, and replaying one is treated by the server as an
 * attack — it revokes the whole family. A single page navigation fans out into several server
 * requests (the document plus any prefetches), all carrying the same cookie, so without this map
 * they would race to spend the same token and the user would be signed out for loading one page.
 *
 * Keyed by token rather than a single global slot on purpose: a global slot would hand one user's
 * result to a different user's request, which resolves as a spurious success and then fails
 * confusingly downstream.
 */
const inFlight = new Map<string, Promise<RefreshOutcome>>();

async function refresh(
  refreshToken: string,
  edge: Record<string, string>,
): Promise<RefreshOutcome> {
  const existing = inFlight.get(refreshToken);
  if (existing) {
    return existing;
  }

  const attempt = (async (): Promise<RefreshOutcome> => {
    try {
      const response = await fetch(`${API_BASE}/api/v1/auth/refresh`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Nexora-Platform': 'web',
          'X-Nexora-App-Version': process.env.NEXT_PUBLIC_APP_VERSION ?? '0.1.0',
          ...edge,
        },
        body: JSON.stringify({ refreshToken }),
        cache: 'no-store',
        redirect: 'error',
      });
      return await readRefreshOutcome(response);
    } catch {
      return { kind: 'unavailable' };
    } finally {
      inFlight.delete(refreshToken);
    }
  })();

  inFlight.set(refreshToken, attempt);
  return attempt;
}

/**
 * A stable, random, per-browser device id.
 *
 * The API uses it for new-device sign-in alerts, the sessions list, and to bind an MFA ticket to the
 * browser that passed the password step. Without one every web sign-in looked like a new device. It is
 * random and carries nothing about the device — it is a name for "this browser", not a fingerprint.
 */
function withDevice(response: NextResponse, deviceId: string, issued: boolean) {
  if (issued) {
    response.cookies.set(DEVICE_COOKIE, deviceId, {
      ...cookieOptions(),
      maxAge: DEVICE_MAX_AGE_SECONDS,
    });
  }
  return response;
}

export async function middleware(request: NextRequest) {
  const accessToken = request.cookies.get(ACCESS_COOKIE)?.value;
  const refreshToken = request.cookies.get(REFRESH_COOKIE)?.value;

  const existingDevice = validDeviceId(request.cookies.get(DEVICE_COOKIE)?.value);
  const deviceId = existingDevice ?? `web-${crypto.randomUUID()}`;
  const issued = existingDevice === undefined;
  if (issued) {
    // Set on the request too, so the render that follows — often the sign-in itself — already sends it.
    request.cookies.set(DEVICE_COOKIE, deviceId);
  }
  const passThrough = () =>
    withDevice(
      issued ? NextResponse.next({ request: { headers: request.headers } }) : NextResponse.next(),
      deviceId,
      issued,
    );

  // Nothing to refresh with, or nothing to refresh. Either way this request passes through
  // untouched and the layout decides what the viewer may see.
  if (!refreshToken || !needsRefresh(accessToken)) {
    return passThrough();
  }

  const refreshed = await refresh(refreshToken, edgeHeadersFrom(request.headers, deviceId));

  if (refreshed.kind === 'unavailable') {
    // Keep the existing cookies. A provider outage, limiter or incomplete response has not
    // established that this session ended. The application gate still checks the API.
    return passThrough();
  }
  if (refreshed.kind === 'revoked') {
    // Clear the current render's credentials as well as the browser's, so the layout does not
    // attempt to rotate a token the API has just refused.
    request.cookies.delete(ACCESS_COOKIE);
    request.cookies.delete(REFRESH_COOKIE);
    const response = withDevice(
      NextResponse.next({ request: { headers: request.headers } }),
      deviceId,
      issued,
    );
    response.cookies.delete(ACCESS_COOKIE);
    response.cookies.delete(REFRESH_COOKIE);
    return response;
  }

  // Update the *request* so this render sees both replacement credentials, and the *response*
  // so the browser keeps them. Otherwise a same-request server action would use the spent refresh.
  const { accessToken: nextAccessToken, refreshToken: nextRefreshToken } = refreshed.tokens;
  request.cookies.set(ACCESS_COOKIE, nextAccessToken);
  request.cookies.set(REFRESH_COOKIE, nextRefreshToken);

  const response = withDevice(
    NextResponse.next({ request: { headers: request.headers } }),
    deviceId,
    issued,
  );

  const options = cookieOptions();
  response.cookies.set(ACCESS_COOKIE, nextAccessToken, options);
  response.cookies.set(REFRESH_COOKIE, nextRefreshToken, {
    ...options,
    maxAge: REFRESH_MAX_AGE_SECONDS,
  });

  return response;
}

export const config = {
  /*
   * Everything except Next's own assets and static files.
   *
   * Refreshing on a request for an icon would spend a single-use token to render an image, and the
   * asset requests outnumber the page requests, so the map above would be doing real work for no
   * reason.
   */
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)',
  ],
};
