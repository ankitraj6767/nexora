import { NextResponse, type NextRequest } from 'next/server';
import { DEVICE_COOKIE, edgeHeadersFrom } from '@/lib/edge-core';

/**
 * Token refresh, done here because this is the only place in a page navigation that can write cookies.
 *
 * Same reasoning as the sibling apps' middleware: `lib/api.ts` refreshes on a 401, which works from a
 * Server Action but not from a Server Component render, where Next.js refuses `cookies().set()`. The
 * failure mode is silent — the refresh succeeds, the server rotates the family, and the new pair is
 * discarded because it cannot be written — so the browser keeps a spent token and every later request
 * fails.
 *
 * This deliberately does <b>not</b> gate access. A cookie proves nothing; only the API can say whether
 * a token is valid, revoked, or attached to an account whose roles changed a minute ago. The gate
 * lives in `(studio)/layout.tsx`, backed by a real call.
 */

const ACCESS_COOKIE = 'nxcr_at';
const REFRESH_COOKIE = 'nxcr_rt';

const API_BASE = process.env.NEXORA_API_URL ?? 'http://localhost:8080';

/** Refresh this long before expiry, so a slow render cannot land after it. */
const EXPIRY_SKEW_SECONDS = 60;

const REFRESH_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;

/** Mirrors `lib/session.ts`. Read per request: `next build` inlines `NODE_ENV` into a constant. */
function cookieSecure(): boolean {
  const explicit = process.env.NEXORA_CREATOR_COOKIE_SECURE ?? process.env.NEXORA_COOKIE_SECURE;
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
 * Unverified is correct: this decides only whether to spend a network call on a refresh, and the API
 * rejects a forged token on the next request regardless.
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

interface RefreshResult {
  accessToken: string;
  refreshToken: string;
}

/**
 * In-flight refreshes, keyed by the token being spent, so a page's fan-out of requests does not race
 * to spend one single-use token and trip the server's replay revocation.
 */
const inFlight = new Map<string, Promise<RefreshResult | null>>();

async function refresh(
  refreshToken: string,
  edge: Record<string, string>,
): Promise<RefreshResult | null> {
  const existing = inFlight.get(refreshToken);
  if (existing) {
    return existing;
  }

  const attempt = (async (): Promise<RefreshResult | null> => {
    try {
      const response = await fetch(`${API_BASE}/api/v1/auth/refresh`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Nexora-Platform': 'creator',
          'X-Nexora-App-Version': process.env.NEXT_PUBLIC_APP_VERSION ?? '0.1.0',
          ...edge,
        },
        body: JSON.stringify({ refreshToken }),
        cache: 'no-store',
      });

      if (!response.ok) {
        return null;
      }
      return (await response.json()) as RefreshResult;
    } catch {
      return null;
    } finally {
      inFlight.delete(refreshToken);
    }
  })();

  inFlight.set(refreshToken, attempt);
  return attempt;
}

export async function middleware(request: NextRequest) {
  const accessToken = request.cookies.get(ACCESS_COOKIE)?.value;
  const refreshToken = request.cookies.get(REFRESH_COOKIE)?.value;

  if (!refreshToken || !needsRefresh(accessToken)) {
    return NextResponse.next();
  }

  const refreshed = await refresh(
    refreshToken,
    edgeHeadersFrom(request.headers, request.cookies.get(DEVICE_COOKIE)?.value),
  );

  if (!refreshed) {
    if (accessToken) {
      const response = NextResponse.next();
      response.cookies.delete(ACCESS_COOKIE);
      response.cookies.delete(REFRESH_COOKIE);
      return response;
    }
    return NextResponse.next();
  }

  request.cookies.set(ACCESS_COOKIE, refreshed.accessToken);

  const response = NextResponse.next({ request: { headers: request.headers } });
  const options = cookieOptions();
  response.cookies.set(ACCESS_COOKIE, refreshed.accessToken, options);
  response.cookies.set(REFRESH_COOKIE, refreshed.refreshToken, {
    ...options,
    maxAge: REFRESH_MAX_AGE_SECONDS,
  });

  return response;
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)',
  ],
};
