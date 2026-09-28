// Server-only by construction: `next/headers` cannot be imported into a client bundle. Deliberately not a
// `'use server'` module, for the same reason as `mfa-challenge.ts`: that would make `readInviteToken` a
// callable action and hand the token to JavaScript.
import { cookies } from 'next/headers';
import { cookieSecure } from './session';

/**
 * The invite link a visitor arrived through, carried from `/join/[token]` to the registration form.
 *
 * <h2>Why a cookie</h2>
 * The token is a bearer credential for the inviter's link. In a query string it would be copied into
 * history, referrers and logs at every hop; in a hidden field it would sit in page source. An httpOnly
 * cookie scoped to `/register` is sent only to the one route that needs it, is unreadable from script, and
 * survives the visitor wandering off to read the privacy policy and coming back.
 *
 * <h2>Short-lived</h2>
 * An hour: long enough to fill the form, short enough that a shared computer does not attach the next
 * person's account to somebody else's invite. It is cleared as soon as a registration is submitted — the
 * server records the redemption as pending then, and completes it itself when the address is verified.
 */
const INVITE_COOKIE = 'nx_invite';
const INVITE_PATH = '/register';
const INVITE_MAX_AGE_SECONDS = 60 * 60;

/** Mirrors the API's `RegisterRequest.inviteToken` rule, so a mangled token is dropped rather than refused. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function isInviteToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_PATTERN.test(value);
}

export async function setInviteToken(token: string): Promise<boolean> {
  if (!isInviteToken(token)) {
    return false;
  }
  try {
    (await cookies()).set(INVITE_COOKIE, token, {
      httpOnly: true,
      secure: cookieSecure(),
      sameSite: 'lax',
      path: INVITE_PATH,
      maxAge: INVITE_MAX_AGE_SECONDS,
    });
    return true;
  } catch {
    return false;
  }
}

/** The pending invite token, or `undefined` when there is none or it is not token-shaped. */
export async function readInviteToken(): Promise<string | undefined> {
  const raw = (await cookies()).get(INVITE_COOKIE)?.value;
  return isInviteToken(raw) ? raw : undefined;
}

export async function clearInviteToken(): Promise<void> {
  try {
    (await cookies()).delete({ name: INVITE_COOKIE, path: INVITE_PATH });
  } catch {
    // Not writable in this context. It expires on its own within the hour.
  }
}
