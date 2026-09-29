// Server-only by construction, like `mfa-challenge.ts`: the device ticket is a short-lived credential and must
// never reach JavaScript or a URL.
import { cookies } from 'next/headers';
import { cookieSecure } from './session';

/**
 * The new-device verification step, carried between the password screen and `/login/device`.
 *
 * The API answers a password sign-in from an unrecognised device with `DEVICE_VERIFICATION_REQUIRED` when its
 * policy asks for it (staff, or a risky account with no second factor) and sends a six-digit code to the
 * account's verified contact. The ticket that redeems it lives here: httpOnly, scoped to `/login`, expiring with
 * the ticket. `channel` and `destinationHint` are what the screen shows ("we emailed a code to a•••@example.com").
 */
const DEVICE_COOKIE = 'nx_dev';

export interface DeviceChallenge {
  ticket: string;
  channel?: string;
  destinationHint?: string;
  expiresAt?: string;
}

export async function setDeviceChallenge(challenge: DeviceChallenge): Promise<boolean> {
  const expires = challenge.expiresAt ? Date.parse(challenge.expiresAt) : Number.NaN;
  const maxAge = Number.isFinite(expires)
    ? Math.max(1, Math.min(900, Math.floor((expires - Date.now()) / 1000)))
    : 600;
  try {
    (await cookies()).set(DEVICE_COOKIE, JSON.stringify(challenge), {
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

export async function readDeviceChallenge(): Promise<DeviceChallenge | null> {
  const raw = (await cookies()).get(DEVICE_COOKIE)?.value;
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<DeviceChallenge>;
    if (typeof parsed.ticket !== 'string' || parsed.ticket === '') {
      return null;
    }
    return {
      ticket: parsed.ticket,
      ...(typeof parsed.channel === 'string' ? { channel: parsed.channel } : {}),
      ...(typeof parsed.destinationHint === 'string'
        ? { destinationHint: parsed.destinationHint }
        : {}),
      ...(typeof parsed.expiresAt === 'string' ? { expiresAt: parsed.expiresAt } : {}),
    };
  } catch {
    return null;
  }
}

export async function clearDeviceChallenge(): Promise<void> {
  try {
    (await cookies()).delete({ name: DEVICE_COOKIE, path: '/login' });
  } catch {
    // Not writable in this context. It expires with the ticket regardless.
  }
}
