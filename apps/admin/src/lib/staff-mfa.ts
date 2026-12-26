import { cookies } from 'next/headers';
import { cookieSecure } from './session';
import { safeReturnPath } from './validate';

/** Never a Server Action export: the device-bound pending ticket stays in an httpOnly staff cookie. */
export const STAFF_MFA_COOKIE = 'nxs_mfa';
const MFA_PATH = '/login';
const MAX_AGE = 300;
export type StaffFactor = 'webauthn' | 'totp' | 'recovery-code';
export interface StaffMfaChallenge {
  ticket: string;
  methods: StaffFactor[];
  expiresAt: string;
  returnTo: string;
}

export function staffMfaChallenge(
  ticket: unknown,
  methods: unknown,
  expiresAt: unknown,
  returnTo: unknown,
): StaffMfaChallenge | null {
  if (
    typeof ticket !== 'string' ||
    ticket.length === 0 ||
    ticket !== ticket.trim() ||
    ticket.length > 128 ||
    !Array.isArray(methods) ||
    typeof expiresAt !== 'string' ||
    !Number.isFinite(Date.parse(expiresAt)) ||
    Date.parse(expiresAt) <= Date.now() ||
    typeof returnTo !== 'string'
  )
    return null;
  const offered: unknown[] = methods;
  const accepted = offered.filter(
    (method): method is StaffFactor =>
      method === 'webauthn' || method === 'totp' || method === 'recovery-code',
  );
  if (!accepted.length) return null;
  return {
    ticket,
    methods: [...new Set(accepted)],
    expiresAt,
    returnTo: safeReturnPath(returnTo) ?? '/',
  };
}
export async function setStaffMfa(challenge: StaffMfaChallenge): Promise<boolean> {
  const remaining = Math.min(
    MAX_AGE,
    Math.floor((Date.parse(challenge.expiresAt) - Date.now()) / 1000),
  );
  if (remaining < 1) return false;
  try {
    const jar = await cookies();
    const value = JSON.stringify(challenge);
    if (encodeURIComponent(value).length > 3500) return false;
    jar.set(STAFF_MFA_COOKIE, value, {
      httpOnly: true,
      secure: cookieSecure(),
      sameSite: 'strict',
      path: MFA_PATH,
      maxAge: remaining,
    });
    if (jar.get(STAFF_MFA_COOKIE)?.value !== value) {
      jar.delete({ name: STAFF_MFA_COOKIE, path: MFA_PATH });
      return false;
    }
    return true;
  } catch {
    return false;
  }
}
export async function readStaffMfa(): Promise<StaffMfaChallenge | null> {
  try {
    const value = (await cookies()).get(STAFF_MFA_COOKIE)?.value;
    if (!value) return null;
    const decoded: unknown = JSON.parse(value);
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return null;
    const fields = decoded as Record<string, unknown>;
    return staffMfaChallenge(fields.ticket, fields.methods, fields.expiresAt, fields.returnTo);
  } catch {
    return null;
  }
}
export async function clearStaffMfa(): Promise<boolean> {
  try {
    const jar = await cookies();
    jar.delete({ name: STAFF_MFA_COOKIE, path: MFA_PATH });
    return !jar.get(STAFF_MFA_COOKIE)?.value;
  } catch {
    return false;
  }
}
