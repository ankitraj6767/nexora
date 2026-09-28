/**
 * Where a staff invitation link lands, and how its token is carried.
 *
 * The invite mail links to `${adminBaseUrl}/staff/accept?token=…`. `middleware.ts` moves the token out of
 * the URL into an httpOnly cookie scoped to this path and redirects to the bare path, so the token is never
 * rendered into a page, kept in history as the current URL, carried through the sign-in return, or readable
 * by script. The accept action reads it from the cookie.
 *
 * Pure constants: imported by the edge middleware, which cannot load `next/headers`.
 */

export const INVITATION_PATH = '/staff/accept';

export const INVITATION_COOKIE = 'nxs_invite';

/**
 * An hour. Long enough to sign in (and, if need be, sign out and back in with the right factor); short
 * enough that a shared machine does not keep it. The link itself works for seven days and can simply be
 * opened again.
 */
export const INVITATION_COOKIE_MAX_AGE_SECONDS = 60 * 60;
