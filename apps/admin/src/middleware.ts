import { NextResponse, type NextRequest } from 'next/server';
import { DEVICE_COOKIE, edgeHeadersFrom } from '@/lib/edge-core';
import {
  INVITATION_COOKIE,
  INVITATION_COOKIE_MAX_AGE_SECONDS,
  INVITATION_PATH,
} from '@/lib/invitation';
import { INVITATION_TOKEN_MAX } from '@/lib/limits';

/**
 * Token refresh, done here because this is the only place in a page navigation that can write cookies.
 *
 * Same reasoning as `apps/web/src/middleware.ts`: `lib/api.ts` refreshes on a 401, which works from a
 * Server Action but not from a Server Component render, where Next.js refuses `cookies().set()`. The
 * failure mode is not a visible error — the refresh has already succeeded, so the server has rotated
 * the family, and the new pair is then discarded because it cannot be written. The browser keeps a
 * spent token and every later request fails.
 *
 * This deliberately does **not** gate access. A cookie proves nothing; only the API can say whether a
 * token is valid, revoked, or attached to an account whose roles were withdrawn a minute ago. The gate
 * lives in `(console)/layout.tsx`, backed by a real call.
 *
 * One other job, for the same reason (only here can a navigation write a cookie): a staff invitation link's
 * token is moved out of the URL. See `stashInvitationToken`.
 */

const ACCESS_COOKIE = 'nxs_at';
const REFRESH_COOKIE = 'nxs_rt';

const API_BASE = process.env.NEXORA_API_URL ?? 'http://localhost:8080';

/** Refresh this long before expiry, so a slow render cannot land after it. */
const EXPIRY_SKEW_SECONDS = 60;

const REFRESH_MAX_AGE_SECONDS = 60 * 60 * 12;

/** Mirrors `lib/session.ts`. Read per request: `next build` inlines `NODE_ENV` into a constant. */
function cookieSecure(): boolean {
  const explicit = process.env.NEXORA_ADMIN_COOKIE_SECURE ?? process.env.NEXORA_COOKIE_SECURE;
  if (explicit !== undefined) {
    return explicit !== 'false';
  }
  return process.env.NODE_ENV !== 'development';
}

function cookieOptions() {
  return {
    httpOnly: true,
    secure: cookieSecure(),
    sameSite: 'strict' as const,
    path: '/',
  };
}

/**
 * Reads `exp` from a JWT without verifying the signature.
 *
 * Unverified is correct: this decides only whether to spend a network call on a refresh, and the API
 * rejects a forged token on the next request regardless. Verifying here would put a key-management
 * dependency at the edge in exchange for nothing.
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
    // Unreadable, so refresh — the safe direction, since the alternative is presenting a token the
    // API will reject.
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
 * In-flight refreshes, keyed by the token being spent.
 *
 * A single console page fans out into the document plus any prefetches, all carrying the same cookie.
 * Without this they race to spend one single-use token, and the server treats the replay as theft and
 * revokes the family — signing a moderator out for opening a page.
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
          'X-Nexora-Platform': 'admin',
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
      // The API is unreachable. Distinct from a rejected token: cookies are left alone so a blip does
      // not sign the whole moderation team out.
      return null;
    } finally {
      inFlight.delete(refreshToken);
    }
  })();

  inFlight.set(refreshToken, attempt);
  return attempt;
}

/**
 * Moves a staff invitation token from the URL into a path-scoped httpOnly cookie, then redirects to the
 * bare path. See `lib/invitation.ts`.
 *
 * `sameSite: 'lax'`, unlike the session cookies, and deliberately: this cookie is set on — and must be sent
 * with — the top-level navigation that arrives from a mail client, which is cross-site and so withholds a
 * `strict` cookie. It is scoped to `/staff/accept`, grants nothing by itself (acceptance also needs this
 * console's session, the account's verified matching email and the role's factor), and the accept write is
 * a Server Action, which Next.js refuses from another origin.
 */
function stashInvitationToken(request: NextRequest): NextResponse {
  const token = request.nextUrl.searchParams.get('token')?.trim() ?? '';
  const target = request.nextUrl.clone();
  target.search = '';
  const response = NextResponse.redirect(target, 303);
  response.headers.set('Cache-Control', 'no-store');
  if (token !== '' && token.length <= INVITATION_TOKEN_MAX) {
    response.cookies.set(INVITATION_COOKIE, token, {
      httpOnly: true,
      secure: cookieSecure(),
      sameSite: 'lax',
      path: INVITATION_PATH,
      maxAge: INVITATION_COOKIE_MAX_AGE_SECONDS,
    });
  } else {
    // A malformed link must not leave an older token in place to be accepted in its stead.
    response.cookies.set(INVITATION_COOKIE, '', { path: INVITATION_PATH, maxAge: 0 });
  }
  return response;
}

export async function middleware(request: NextRequest) {
  if (request.nextUrl.pathname === INVITATION_PATH && request.nextUrl.searchParams.has('token')) {
    return stashInvitationToken(request);
  }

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
      // An expired access token with a refresh token the server will not honour. Leaving them in
      // place makes every request fail identically forever, so they are cleared and the layout sends
      // the reviewer to sign in once.
      const response = NextResponse.next();
      response.cookies.delete(ACCESS_COOKIE);
      response.cookies.delete(REFRESH_COOKIE);
      return response;
    }
    return NextResponse.next();
  }

  // Update the request so this render sees the new token, and the response so the browser keeps it.
  // Doing only the latter refreshes successfully and still renders signed-out.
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
  /*
   * Everything except Next's own assets. Refreshing on an icon request would spend a single-use token
   * to render an image, and asset requests outnumber page requests.
   */
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)',
  ],
};
