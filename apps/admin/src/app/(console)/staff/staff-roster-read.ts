import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import type { AccountState, StaffMember } from '@/lib/types';
import { isUuid } from '@/lib/validate';
import { checkedRoleGrants } from '../users/[userId]/account-detail-read';
const states = new Set<AccountState>([
  'PENDING_VERIFICATION',
  'ACTIVE',
  'DEACTIVATED',
  'SUSPENDED',
  'BANNED',
  'DELETION_PENDING',
  'DELETED',
]);
const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
const text = (raw: unknown, max: number): raw is string =>
  typeof raw === 'string' && raw.trim().length > 0 && [...raw].length <= max;

/** Native roster is all accounts with a non-USER grant, even product or lapsed grants; not active staff. */
export function checkedStaffRoster(raw: unknown): StaffMember[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>(),
    rows: StaffMember[] = [];
  for (const value of raw as unknown[]) {
    const row = object(value);
    if (
      !row ||
      typeof row.userId !== 'string' ||
      !isUuid(row.userId) ||
      seen.has(row.userId.toLowerCase()) ||
      !text(row.handle, 24) ||
      !text(row.displayName, 50) ||
      typeof row.state !== 'string' ||
      !states.has(row.state as AccountState)
    )
      return null;
    const grants = checkedRoleGrants(row.grants);
    // The native roster excludes USER. An account whose grants vanished mid-read is unconfirmed,
    // not a staff-disabled assertion or an invented empty row.
    if (!grants || grants.length === 0 || grants.some((grant) => grant.role === 'USER'))
      return null;
    seen.add(row.userId.toLowerCase());
    rows.push({
      userId: row.userId,
      handle: row.handle,
      displayName: row.displayName,
      state: row.state as AccountState,
      grants: grants.map(({ grantId, role, active, grantedAt, expiresAt }) => ({
        grantId,
        role,
        active,
        grantedAt,
        expiresAt,
      })),
    });
  }
  return rows;
}
export async function readStaffRoster(): Promise<Read<StaffMember[]>> {
  try {
    const data = checkedStaffRoster(
      await api<unknown>('/api/v1/admin/staff', { expectedStatus: 200, cache: 'no-store' }),
    );
    return data === null
      ? {
          status: 'error',
          message:
            'The server returned an unconfirmed roster. Reload before managing staff access.',
        }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return {
      status: 'error',
      message: 'The roster is unavailable. Reload before managing staff access.',
    };
  }
}
