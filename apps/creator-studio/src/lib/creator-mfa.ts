import { cookies } from 'next/headers';
import { cookieSecure } from './session';

/** Never a Server Action export: the device-bound pending ticket stays in an httpOnly creator cookie. */
export const CREATOR_MFA_COOKIE = 'nxcr_mfa';
const MFA_PATH = '/login';
const MAX_AGE = 300;
export type CreatorFactor = 'webauthn' | 'totp' | 'recovery-code';
export interface CreatorMfaChallenge {
  ticket: string;
  methods: CreatorFactor[];
  expiresAt: string;
}

export function creatorMfaChallenge(
  ticket: unknown,
  methods: unknown,
  expiresAt: unknown,
): CreatorMfaChallenge | null {
  if (
    typeof ticket !== 'string' ||
    ticket.length === 0 ||
    ticket !== ticket.trim() ||
    ticket.length > 128 ||
    !Array.isArray(methods) ||
    typeof expiresAt !== 'string' ||
    !Number.isFinite(Date.parse(expiresAt)) ||
    Date.parse(expiresAt) <= Date.now()
  )
    return null;
  const offered: unknown[] = methods;
  const accepted = offered.filter(
    (method): method is CreatorFactor =>
      method === 'webauthn' || method === 'totp' || method === 'recovery-code',
  );
  if (!accepted.length) return null;
  return {
    ticket,
    methods: [...new Set(accepted)],
    expiresAt,
  };
}
export async function setCreatorMfa(challenge: CreatorMfaChallenge): Promise<boolean> {
  const remaining = Math.min(
    MAX_AGE,
    Math.floor((Date.parse(challenge.expiresAt) - Date.now()) / 1000),
  );
  if (remaining < 1) return false;
  try {
    const jar = await cookies();
    const value = JSON.stringify(challenge);
    if (encodeURIComponent(value).length > 3500) return false;
    jar.set(CREATOR_MFA_COOKIE, value, {
      httpOnly: true,
      secure: cookieSecure(),
      sameSite: 'strict',
      path: MFA_PATH,
      maxAge: remaining,
    });
    if (jar.get(CREATOR_MFA_COOKIE)?.value !== value) {
      jar.delete({ name: CREATOR_MFA_COOKIE, path: MFA_PATH });
      return false;
    }
    return true;
  } catch {
    return false;
  }
}
export async function readCreatorMfa(): Promise<CreatorMfaChallenge | null> {
  try {
    const value = (await cookies()).get(CREATOR_MFA_COOKIE)?.value;
    if (!value) return null;
    const decoded: unknown = JSON.parse(value);
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return null;
    const fields = decoded as Record<string, unknown>;
    return creatorMfaChallenge(fields.ticket, fields.methods, fields.expiresAt);
  } catch {
    return null;
  }
}
export async function clearCreatorMfa(): Promise<boolean> {
  try {
    const jar = await cookies();
    if (jar.get(CREATOR_MFA_COOKIE)?.value)
      jar.delete({ name: CREATOR_MFA_COOKIE, path: MFA_PATH });
    return !jar.get(CREATOR_MFA_COOKIE)?.value;
  } catch {
    return false;
  }
}
