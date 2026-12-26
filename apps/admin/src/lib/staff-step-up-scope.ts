import { createHash } from 'node:crypto';
import { isUuid } from './validate';
import { getAccessToken } from './session';

/** Nonsecret stale-view marker only. Backend authentication and permission checks remain authoritative. */
export interface StaffStepUpScope {
  userId: string;
  binding: string;
}
/** A marker can be derived in the hardware-gated layout before /users/me is available.
 * It does not attest identity or role; only the authenticated carve-out endpoints can do that. */
export function tokenStaffStepUpScope(token: string | undefined): StaffStepUpScope | null {
  if (!token) return null;
  try {
    const parts = token.split('.');
    const payload = parts[1];
    if (parts.length !== 3 || !payload || payload.length > 8192) return null;
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      sub?: unknown;
      sid?: unknown;
    };
    if (
      typeof claims.sub !== 'string' ||
      !isUuid(claims.sub) ||
      typeof claims.sid !== 'string' ||
      !isUuid(claims.sid)
    )
      return null;
    const binding = createHash('sha256')
      .update('nexora.staff.step-up.session.v1\0')
      .update(claims.sub)
      .update('\0')
      .update(claims.sid)
      .digest('hex');
    return { userId: claims.sub, binding };
  } catch {
    return null;
  }
}
export function staffStepUpScope(
  token: string | undefined,
  expectedUserId: string | undefined,
): StaffStepUpScope | null {
  if (!isUuid(expectedUserId)) return null;
  const scope = tokenStaffStepUpScope(token);
  return scope?.userId === expectedUserId ? scope : null;
}
export async function sameStaffStepUpScope(
  scope: StaffStepUpScope | null | undefined,
): Promise<boolean> {
  if (
    !scope ||
    !isUuid(scope.userId) ||
    typeof scope.binding !== 'string' ||
    !/^[a-f0-9]{64}$/.test(scope.binding)
  )
    return false;
  const current = staffStepUpScope(await getAccessToken(), scope.userId);
  return current?.binding === scope.binding;
}

/** The rotated token is only correlated to the current scope and factor. Authenticated API readback remains authority. */
export function matchesHardwareTokenScope(
  token: string | undefined,
  expected: StaffStepUpScope,
): boolean {
  if (!token) return false;
  const scope = staffStepUpScope(token, expected.userId);
  if (scope?.binding !== expected.binding) return false;
  try {
    const payload = token.split('.')[1];
    if (!payload) return false;
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      amr?: unknown;
    };
    return (
      Array.isArray(claims.amr) &&
      claims.amr.every((value: unknown) => typeof value === 'string') &&
      claims.amr.includes('webauthn')
    );
  } catch {
    return false;
  }
}
