// Server-only: reads and writes httpOnly cookies. Deliberately not 'use server'.
import { createHash, randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { cookieSecure } from './session';

/**
 * The web half of Google and Apple sign-in: the per-attempt secrets that must survive the trip to the provider
 * and back, and the ticket for a signup that is waiting for a handle.
 *
 * <h2>What lives in the attempt cookie, and why</h2>
 * The `state` (compared on return, so a callback we did not start is refused — the CSRF half of OAuth), the PKCE
 * verifier (so an intercepted code is useless without it) and the API's nonce (which the ID token must carry).
 * All three are secrets for ten minutes, so the cookie is httpOnly, scoped to `/oauth`, and deleted on return.
 */

export type OAuthProviderSlug = 'google' | 'apple';
export type OAuthIntent = 'signin' | 'link';

export interface OAuthAttempt {
  provider: OAuthProviderSlug;
  intent: OAuthIntent;
  state: string;
  verifier: string;
  nonce: string;
  linkOwner?: { userId: string; binding: string };
}

const ATTEMPT_COOKIE = 'nx_oauth';
const SIGNUP_COOKIE = 'nx_oauth_signup';

export function isProvider(value: string): value is OAuthProviderSlug {
  return value === 'google' || value === 'apple';
}

export function providerName(provider: OAuthProviderSlug): string {
  return provider === 'google' ? 'Google' : 'Apple';
}

/**
 * The public origin of this app. `NEXORA_WEB_ORIGIN` when set, because behind a proxy the request's own origin is
 * the proxy's view; otherwise the request's. The API only accepts a redirect under an origin it was configured
 * with, so a wrong value here fails closed.
 */
export function webOrigin(requestOrigin: string): string {
  const configured = process.env.NEXORA_WEB_ORIGIN;
  return (configured && configured.trim() !== '' ? configured : requestOrigin).replace(/\/+$/, '');
}

export function redirectUri(origin: string, provider: OAuthProviderSlug): string {
  return `${origin}/oauth/${provider}/callback`;
}

function base64url(bytes: Buffer): string {
  return bytes.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** A fresh state and PKCE pair. */
export function newAttemptSecrets(): { state: string; verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(48));
  return {
    state: base64url(randomBytes(24)),
    verifier,
    challenge: base64url(createHash('sha256').update(verifier).digest()),
  };
}

export async function saveAttempt(attempt: OAuthAttempt): Promise<void> {
  (await cookies()).set(ATTEMPT_COOKIE, JSON.stringify(attempt), {
    httpOnly: true,
    secure: cookieSecure(),
    sameSite: 'lax',
    path: '/oauth',
    maxAge: 600,
  });
}

/** Store this exact sign-in attempt only for its native acknowledged lifetime.
 * Never leave for the provider until the same server-side cookie can be read back. */
export async function saveSigninAttempt(
  attempt: OAuthAttempt,
  expiresAt: string,
): Promise<boolean> {
  if (attempt.intent !== 'signin' || attempt.linkOwner) return false;
  const expires = Date.parse(expiresAt);
  const maxAge = Math.min(600, Math.floor((expires - Date.now()) / 1000));
  if (!Number.isFinite(maxAge) || maxAge <= 0) return false;
  const raw = JSON.stringify(attempt);
  try {
    const jar = await cookies();
    jar.set(ATTEMPT_COOKIE, raw, {
      httpOnly: true,
      secure: cookieSecure(),
      sameSite: 'lax',
      path: '/oauth',
      maxAge,
    });
    return jar.get(ATTEMPT_COOKIE)?.value === raw;
  } catch {
    return false;
  }
}

/** Reads and deletes the attempt: it is single-use whatever happens next. */
export async function takeAttempt(): Promise<OAuthAttempt | null> {
  const jar = await cookies();
  const raw = jar.get(ATTEMPT_COOKIE)?.value;
  jar.delete({ name: ATTEMPT_COOKIE, path: '/oauth' });
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<OAuthAttempt>;
    if (
      typeof parsed.provider === 'string' &&
      isProvider(parsed.provider) &&
      (parsed.intent === 'signin' || parsed.intent === 'link') &&
      typeof parsed.state === 'string' &&
      typeof parsed.verifier === 'string' &&
      typeof parsed.nonce === 'string'
    ) {
      return parsed as OAuthAttempt;
    }
  } catch {
    // Unreadable; treated as absent.
  }
  return null;
}

/** Whether a cookie attempt exists, without consuming it. Used by the Apple form_post relay. */
export async function hasAttempt(): Promise<boolean> {
  return (await cookies()).has(ATTEMPT_COOKIE);
}

export interface PendingSignup {
  ticket: string;
  provider: OAuthProviderSlug;
  email: string;
  suggestedName?: string;
}

export async function savePendingSignup(signup: PendingSignup, expiresAt?: string): Promise<void> {
  const expires = expiresAt ? Date.parse(expiresAt) : Number.NaN;
  const maxAge = Number.isFinite(expires)
    ? Math.max(1, Math.min(900, Math.floor((expires - Date.now()) / 1000)))
    : 900;
  (await cookies()).set(SIGNUP_COOKIE, JSON.stringify(signup), {
    httpOnly: true,
    secure: cookieSecure(),
    sameSite: 'lax',
    path: '/',
    maxAge,
  });
}

export async function readPendingSignup(): Promise<PendingSignup | null> {
  const raw = (await cookies()).get(SIGNUP_COOKIE)?.value;
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<PendingSignup>;
    if (
      typeof parsed.ticket === 'string' &&
      typeof parsed.email === 'string' &&
      typeof parsed.provider === 'string' &&
      isProvider(parsed.provider)
    ) {
      return parsed as PendingSignup;
    }
  } catch {
    // Unreadable.
  }
  return null;
}

export async function clearPendingSignup(): Promise<void> {
  try {
    (await cookies()).delete({ name: SIGNUP_COOKIE, path: '/' });
  } catch {
    // Not writable here; it expires on its own.
  }
}

/** The copy for an error code carried back to a page in `?oauth=`. */
export function oauthErrorMessage(code: string | undefined): string | null {
  switch (code) {
    case undefined:
    case '':
      return null;
    case 'OAUTH_LINK_REQUIRED':
      return 'An account already uses that email. Sign in with your password, then connect it in Security settings.';
    case 'CONTACT_NOT_ACCEPTED':
      return 'That account didn’t share a verified email, so we can’t create an account from it. Sign up with your email instead.';
    case 'ACCOUNT_RESTRICTED':
      return 'This account isn’t available right now.';
    case 'RATE_LIMITED':
      return 'Too many attempts. Wait a few minutes and try again.';
    case 'CANCELLED':
      return 'Sign-in was cancelled.';
    case 'NOT_IMPLEMENTED':
      return 'That sign-in option isn’t available here.';
    default:
      return 'We couldn’t complete that sign-in. Please try again.';
  }
}
