import { cookies } from 'next/headers';

/**
 * The creator session, held in httpOnly cookies.
 *
 * Same BFF pattern as `apps/web` and `apps/admin` (`adr/0012`): tokens never reach JavaScript, every
 * authenticated call is made from the server, and the browser has no client-side "am I signed in"
 * check.
 *
 * <h2>The cookie names differ from the other two apps, and that is not cosmetic</h2>
 * Cookies are scoped by <b>host</b>, not by port. In local development, and in any deployment that
 * puts these apps on one hostname, `apps/web` on :3100, `apps/admin` on :3200 and this studio on
 * :3300 share one cookie jar. Reusing `nx_at` (web) or `nxs_at` (admin) would mean signing in here
 * silently replaced another app's session, and which identity a request carried would depend on
 * browsing order. Distinct names (`nxcr_` for creator) keep the three sessions independent, which is
 * what they are.
 */

const ACCESS_COOKIE = 'nxcr_at';
const REFRESH_COOKIE = 'nxcr_rt';

/**
 * Whether to mark the session cookies `Secure`.
 *
 * Read on every call and driven by a dedicated variable rather than `NODE_ENV`, for the reason the
 * sibling apps document at length: `next build` inlines `process.env.NODE_ENV` into a literal, so a
 * module-level constant compiles to a fixed value and the conditional stops being one. Defaults to
 * `true`, because a session token readable by an intermediary is far worse than sign-in breaking over
 * plain HTTP, which is loud and local.
 */
function cookieSecure(): boolean {
  const explicit = process.env.NEXORA_CREATOR_COOKIE_SECURE ?? process.env.NEXORA_COOKIE_SECURE;
  if (explicit !== undefined) {
    return explicit !== 'false';
  }
  return process.env.NODE_ENV !== 'development';
}

/**
 * `sameSite: 'lax'`, like the public app rather than the staff console.
 *
 * A creator may follow a link from a notification email (a verification, a page-verification result)
 * straight into the studio, and `strict` would strip the cookie from that top-level navigation and
 * bounce them to sign-in. `lax` covers CSRF for the navigation case and Server Actions add their own
 * origin check on top.
 */
function baseCookie() {
  return {
    httpOnly: true,
    secure: cookieSecure(),
    sameSite: 'lax',
    path: '/',
  } as const;
}

/**
 * How long the browser keeps the refresh cookie. Shorter than the public app's 25 days: the studio is
 * a work surface people sign into deliberately, and a page's contact details and insights are worth
 * treating as more sensitive than an ordinary feed.
 */
const REFRESH_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
}

/**
 * Narrows an API token envelope to a usable session, or explains why it cannot.
 *
 * The one place the optional-to-required step happens. Generated contract types make every field
 * optional — springdoc cannot infer non-nullability from a Java record — so without this a missing
 * token is written into a cookie as the string "undefined" and sign-in reports success. That defect
 * has already happened once in `apps/web`.
 */
export function toSessionTokens(
  envelope: { accessToken?: string; refreshToken?: string } | undefined,
): SessionTokens | null {
  const accessToken = envelope?.accessToken;
  const refreshToken = envelope?.refreshToken;

  if (typeof accessToken !== 'string' || accessToken === '') {
    return null;
  }
  if (typeof refreshToken !== 'string' || refreshToken === '') {
    return null;
  }

  return { accessToken, refreshToken };
}

/**
 * Writes both tokens.
 *
 * @returns `true` if the cookies were persisted, `false` if this context cannot write them
 *
 * Throws on an absent token (a caller bug) and returns `false` when the cookie write is refused (an
 * expected condition — Next.js forbids cookie writes during a Server Component render). The caller has
 * usually just <em>spent</em> a single-use refresh token, so throwing would leave the browser holding a
 * credential the server has already rotated away.
 */
export async function setSession(tokens: SessionTokens): Promise<boolean> {
  if (typeof tokens?.accessToken !== 'string' || tokens.accessToken === '') {
    throw new Error('setSession: accessToken is missing or empty — check the response shape.');
  }
  if (typeof tokens?.refreshToken !== 'string' || tokens.refreshToken === '') {
    throw new Error('setSession: refreshToken is missing or empty — check the response shape.');
  }

  const jar = await cookies();
  const options = baseCookie();

  try {
    // No maxAge on the access cookie: a session cookie, gone when the browser closes. Its real
    // lifetime is the 15 minutes the server enforces on the token, and duplicating that here would
    // only create a second source of truth.
    jar.set(ACCESS_COOKIE, tokens.accessToken, options);
    jar.set(REFRESH_COOKIE, tokens.refreshToken, {
      ...options,
      maxAge: REFRESH_MAX_AGE_SECONDS,
    });
    return true;
  } catch {
    return false;
  }
}

export async function getAccessToken(): Promise<string | undefined> {
  return (await cookies()).get(ACCESS_COOKIE)?.value;
}

export async function getRefreshToken(): Promise<string | undefined> {
  return (await cookies()).get(REFRESH_COOKIE)?.value;
}

/**
 * Clears the session locally.
 *
 * Local only. The caller must `POST /auth/logout` <b>first</b> — clearing first discards the token
 * needed to authenticate the revocation, leaving a live session on the server the person believes they
 * ended.
 */
export async function clearSession(): Promise<boolean> {
  const jar = await cookies();
  try {
    jar.delete(ACCESS_COOKIE);
    jar.delete(REFRESH_COOKIE);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether a session cookie is present.
 *
 * Presence only. Not an authorization decision — only the API can say whether a token is valid,
 * revoked, or attached to an account whose roles changed a minute ago. Used as a cheap pre-filter
 * before the real check.
 */
export async function hasSession(): Promise<boolean> {
  return Boolean(await getAccessToken());
}

export { ACCESS_COOKIE, REFRESH_COOKIE, REFRESH_MAX_AGE_SECONDS, cookieSecure };
