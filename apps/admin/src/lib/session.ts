import { cookies } from 'next/headers';

/**
 * The staff session, held in httpOnly cookies.
 *
 * Same BFF pattern as `apps/web` (`adr/0012`): tokens never reach JavaScript, every authenticated
 * call is made from the server, and the browser has no client-side "am I signed in" check.
 *
 * <h2>The cookie names differ from the public app, and that is not cosmetic</h2>
 * Cookies are scoped by **host**, not by port. In local development and in any deployment that puts
 * both apps on one hostname, `apps/web` on :3100 and this console on :3200 share one cookie jar. Had
 * this app reused `nx_at` / `nx_rt`:
 *
 *   - a moderator's ordinary user session from the public app would be sent to the console, and the
 *     console would attempt to run privileged screens with it;
 *   - signing in here would overwrite the same moderator's public-app session, and signing out of
 *     either would end both;
 *   - worse, whichever app wrote last would win, so which identity a request carried would depend on
 *     browsing order.
 *
 * Distinct names make the two sessions independent, which is what they are. `nxs_` for staff.
 */

const ACCESS_COOKIE = 'nxs_at';
const REFRESH_COOKIE = 'nxs_rt';

/**
 * Whether to mark the session cookies `Secure`.
 *
 * Read on every call and driven by a dedicated variable rather than `NODE_ENV`, for the reason
 * `apps/web/src/lib/session.ts` documents at length: `next build` replaces `process.env.NODE_ENV`
 * with a literal, so a module-level constant compiles to a fixed value and the conditional stops
 * being one. Defaults to `true`, because the loud failure (sign-in broken over plain HTTP) is far
 * better than the silent one (a staff token readable by any intermediary).
 */
function cookieSecure(): boolean {
  const explicit = process.env.NEXORA_ADMIN_COOKIE_SECURE ?? process.env.NEXORA_COOKIE_SECURE;
  if (explicit !== undefined) {
    return explicit !== 'false';
  }
  return process.env.NODE_ENV !== 'development';
}

/**
 * `sameSite: 'strict'`, unlike the public app.
 *
 * `apps/web` uses `lax` because it has to survive a top-level navigation from a verification email.
 * Nothing links into this console from outside, so there is no flow `strict` breaks — and `strict`
 * means a cross-site request cannot carry a staff cookie at all, which removes the entire class of
 * CSRF-by-navigation rather than relying on the API refusing it.
 */
function baseCookie() {
  return {
    httpOnly: true,
    secure: cookieSecure(),
    sameSite: 'strict',
    path: '/',
  } as const;
}

/**
 * Shorter than the public app's 25 days.
 *
 * A staff session is the highest-value credential in the system, and a console left open on an
 * unattended laptop is the realistic threat rather than a stolen token. Twelve hours means a
 * moderator signs in once a shift.
 */
const REFRESH_MAX_AGE_SECONDS = 60 * 60 * 12;

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
}

/**
 * Narrows an API token envelope to a usable session, or explains why it cannot.
 *
 * The one place the optional-to-required step happens. Generated contract types make every field
 * optional — springdoc cannot infer non-nullability from a Java record — so without this a missing
 * token is written into a cookie as the string "undefined" and sign-in reports success. That exact
 * defect has already happened once in `apps/web`.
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
 * expected condition — Next.js forbids cookie writes during a Server Component render). The
 * distinction matters because the caller has usually just *spent* a single-use refresh token:
 * throwing would leave the browser holding a credential the server has already rotated away.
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
 * Local only. The caller must `POST /auth/logout` **first** — clearing first discards the token
 * needed to authenticate the revocation, leaving a live staff session on the server that the person
 * believes they ended.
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
 * revoked, or belongs to an account whose roles were withdrawn thirty seconds ago. Used as a cheap
 * pre-filter before the real check.
 */
export async function hasSession(): Promise<boolean> {
  return Boolean(await getAccessToken());
}

export { ACCESS_COOKIE, REFRESH_COOKIE, REFRESH_MAX_AGE_SECONDS, cookieSecure };
