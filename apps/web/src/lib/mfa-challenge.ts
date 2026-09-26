// Server-only by construction: `next/headers` cannot be imported into a client bundle. Deliberately not a
// `'use server'` module — that would make `readMfaChallenge` a callable action and hand the ticket to
// JavaScript, which is exactly what keeping it in an httpOnly cookie is for.
import { cookies } from 'next/headers';
import { cookieSecure } from './session';

/**
 * The second-factor step, carried between the password screen and `/login/mfa`.
 *
 * In an httpOnly cookie rather than a hidden form field or a query parameter: the ticket is a credential
 * for five minutes, and a URL ends up in history, referrers and logs. Scoped to `/login` so it is sent
 * nowhere else, and expiring with the ticket so a stale one cannot linger.
 */
const MFA_COOKIE = 'nx_mfa';

export interface MfaChallenge {
  ticket: string;
  methods: string[];
  expiresAt?: string;
}

export async function setMfaChallenge(challenge: MfaChallenge): Promise<boolean> {
  const expires = challenge.expiresAt ? Date.parse(challenge.expiresAt) : Number.NaN;
  const maxAge = Number.isFinite(expires)
    ? Math.max(1, Math.min(600, Math.floor((expires - Date.now()) / 1000)))
    : 300;
  try {
    (await cookies()).set(MFA_COOKIE, JSON.stringify(challenge), {
      httpOnly: true,
      secure: cookieSecure(),
      sameSite: 'lax',
      path: '/login',
      maxAge,
    });
    return true;
  } catch {
    return false;
  }
}

/** The pending challenge, or `null` when there is none or it is unreadable. */
export async function readMfaChallenge(): Promise<MfaChallenge | null> {
  const raw = (await cookies()).get(MFA_COOKIE)?.value;
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<MfaChallenge>;
    if (typeof parsed.ticket !== 'string' || parsed.ticket === '') {
      return null;
    }
    return {
      ticket: parsed.ticket,
      methods: Array.isArray(parsed.methods)
        ? parsed.methods.filter((m): m is string => typeof m === 'string')
        : [],
      ...(typeof parsed.expiresAt === 'string' ? { expiresAt: parsed.expiresAt } : {}),
    };
  } catch {
    return null;
  }
}

export async function clearMfaChallenge(): Promise<void> {
  try {
    (await cookies()).delete({ name: MFA_COOKIE, path: '/login' });
  } catch {
    // Not writable in this context. It expires with the ticket regardless.
  }
}
