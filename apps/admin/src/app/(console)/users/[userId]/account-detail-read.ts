import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import type { AccountDetail, AccountState, AdminAccount, Role, RoleGrant } from '@/lib/types';
import { isUuid } from '@/lib/validate';
import { liveSessions } from './session-receipt';

const STATES = new Set<AccountState>([
  'PENDING_VERIFICATION',
  'ACTIVE',
  'DEACTIVATED',
  'SUSPENDED',
  'BANNED',
  'DELETION_PENDING',
  'DELETED',
]);
const ROLES = new Set<Role>([
  'USER',
  'CREATOR',
  'BUSINESS',
  'SUPPORT',
  'MODERATOR',
  'SENIOR_MODERATOR',
  'TRUST_SAFETY_ADMIN',
  'ANALYST',
  'OPERATIONS_ADMIN',
  'ADMIN',
  'SUPER_ADMIN',
  'SERVICE_ACCOUNT',
]);
const AGE_BANDS = new Set(['MINOR_UNDER_13', 'MINOR_13_17', 'ADULT_18_PLUS']);
const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const uuid = (value: unknown): value is string => typeof value === 'string' && isUuid(value);
const instant = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 19) === value.slice(0, 19);
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.trim().length > 0 && [...value].length <= max;
const optionalString = (value: unknown): value is string | null | undefined =>
  value == null || typeof value === 'string';

export function checkedAdminAccount(raw: unknown, userId: string): AdminAccount | null {
  const row = object(raw);
  if (
    !row ||
    !uuid(row.userId) ||
    row.userId.toLowerCase() !== userId.toLowerCase() ||
    !text(row.handle, 24) ||
    !text(row.displayName, 50) ||
    typeof row.state !== 'string' ||
    !STATES.has(row.state as AccountState) ||
    (row.ageBand != null && (typeof row.ageBand !== 'string' || !AGE_BANDS.has(row.ageBand))) ||
    !text(row.accountType, 16) ||
    !text(row.region, 16) ||
    !text(row.locale, 10) ||
    typeof row.staff !== 'boolean' ||
    typeof row.restrictedProcessing !== 'boolean' ||
    !instant(row.createdAt) ||
    (row.lastActiveAt != null && !instant(row.lastActiveAt))
  )
    return null;
  return {
    userId: row.userId,
    handle: row.handle,
    displayName: row.displayName,
    state: row.state as AccountState,
    ageBand: row.ageBand ?? undefined,
    accountType: row.accountType,
    region: row.region,
    locale: row.locale,
    staff: row.staff,
    restrictedProcessing: row.restrictedProcessing,
    createdAt: row.createdAt,
    lastActiveAt: row.lastActiveAt ?? undefined,
  };
}

export function checkedRoleGrants(raw: unknown): RoleGrant[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const rows: RoleGrant[] = [];
  for (const value of raw as unknown[]) {
    const row = object(value);
    if (
      !row ||
      !uuid(row.grantId) ||
      seen.has(row.grantId.toLowerCase()) ||
      typeof row.role !== 'string' ||
      !ROLES.has(row.role as Role) ||
      typeof row.active !== 'boolean' ||
      !instant(row.grantedAt) ||
      (row.grantedBy != null && !uuid(row.grantedBy)) ||
      (row.expiresAt != null && !instant(row.expiresAt)) ||
      !optionalString(row.justification)
    )
      return null;
    seen.add(row.grantId.toLowerCase());
    rows.push({
      grantId: row.grantId,
      role: row.role as Role,
      active: row.active,
      grantedAt: row.grantedAt,
      grantedBy: row.grantedBy ?? undefined,
      expiresAt: row.expiresAt ?? undefined,
      justification: row.justification ?? undefined,
    });
  }
  return rows;
}

/** One native selected account and only its authorized existing role/session fields. */
export function checkedAccountDetail(raw: unknown, userId: string): AccountDetail | null {
  if (!uuid(userId)) return null;
  const row = object(raw);
  if (!row) return null;
  const account = checkedAdminAccount(row.account, userId);
  if (!account) return null;
  const roles = checkedRoleGrants(row.roles);
  const sessions = liveSessions(raw, account.userId);
  if (!roles || !sessions) return null;
  if (
    new Set(sessions.map((s) => s.sessionId.toLowerCase())).size !== sessions.length ||
    sessions.some((s) => !instant(s.createdAt) || !instant(s.lastSeenAt))
  )
    return null;
  return { account, roles, sessions };
}

/** Self is a current native receipt, not a guess from a target account or cookie. */
export function checkedSelfId(raw: unknown): string | null {
  const row = object(raw);
  return row?.isSelf === true && uuid(row.userId) ? row.userId : null;
}

async function accountRead<T>(path: string, parse: (raw: unknown) => T | null): Promise<Read<T>> {
  try {
    const data = parse(await api<unknown>(path, { expectedStatus: 200, cache: 'no-store' }));
    return data === null
      ? {
          status: 'error',
          message: 'The server returned an unconfirmed account read. Reload and try again.',
        }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      if (error.status === 404) return { status: 'not-found' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'We could not reach the API. Reload and try again.' };
  }
}

export function readAccountDetail(userId: string): Promise<Read<AccountDetail>> {
  if (!uuid(userId)) return Promise.resolve({ status: 'not-found' });
  return accountRead(`/api/v1/admin/users/${encodeURIComponent(userId)}`, (raw) =>
    checkedAccountDetail(raw, userId),
  );
}
export function readAccountSelf(): Promise<Read<string>> {
  return accountRead('/api/v1/users/me', checkedSelfId);
}

/** The bare grants list carries no user ID. Bind it to the current, exact native self receipt. */
export function readOwnRoleGrants(self: Read<string>): Promise<Read<RoleGrant[]>> {
  if (self.status !== 'ok') return Promise.resolve(self);
  if (!uuid(self.data))
    return Promise.resolve({
      status: 'error',
      message: 'Current reviewer identity is not confirmed.',
    });
  return accountRead(
    `/api/v1/admin/users/${encodeURIComponent(self.data)}/roles`,
    checkedRoleGrants,
  );
}
