import { api, ApiError, redirectUnauthenticated } from './api';
import type { Read } from './read';
import type { Role, RoleDescription } from './types';

// Native Role enum / RolePermissionCatalogue metadata. This is a receipt check, not a grant policy;
// the server still authorizes every grant independently, including role ceiling and self-refusal.
const CATALOGUE: Record<Role, { rank: number; kind: string }> = {
  USER: { rank: 0, kind: 'PRODUCT' },
  CREATOR: { rank: 1, kind: 'PRODUCT' },
  BUSINESS: { rank: 1, kind: 'PRODUCT' },
  SUPPORT: { rank: 10, kind: 'STAFF' },
  MODERATOR: { rank: 20, kind: 'STAFF' },
  SENIOR_MODERATOR: { rank: 30, kind: 'STAFF' },
  TRUST_SAFETY_ADMIN: { rank: 40, kind: 'STAFF' },
  ANALYST: { rank: 15, kind: 'STAFF' },
  OPERATIONS_ADMIN: { rank: 35, kind: 'STAFF' },
  ADMIN: { rank: 50, kind: 'STAFF' },
  SUPER_ADMIN: { rank: 60, kind: 'BREAK_GLASS' },
  SERVICE_ACCOUNT: { rank: 0, kind: 'MACHINE' },
};
const hardware = new Set<Role>(['TRUST_SAFETY_ADMIN', 'ADMIN', 'SUPER_ADMIN']);
const notGrantable = new Set<Role>(['USER', 'SERVICE_ACCOUNT', 'SUPER_ADMIN']);
const roleOrder = (Object.keys(CATALOGUE) as Role[]).sort(
  (a, b) => CATALOGUE[a].rank - CATALOGUE[b].rank || (a < b ? -1 : a > b ? 1 : 0),
);
const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const permission = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 128 && /^[a-z0-9-]+(?::[a-z0-9-]+)+$/.test(v);

export function checkedRoleMatrix(raw: unknown): RoleDescription[] | null {
  if (!Array.isArray(raw) || raw.length !== roleOrder.length) return null;
  const rows: RoleDescription[] = [];
  for (const [index, value] of (raw as unknown[]).entries()) {
    const row = object(value),
      role = roleOrder[index];
    if (!role || row?.role !== role) return null;
    const spec = CATALOGUE[role],
      staff = spec.kind === 'STAFF' || spec.kind === 'BREAK_GLASS',
      requiresWebauthn = hardware.has(role),
      grantable = !notGrantable.has(role);
    if (
      row.rank !== spec.rank ||
      row.kind !== spec.kind ||
      row.staff !== staff ||
      row.requiresMfa !== staff ||
      row.requiresWebauthn !== requiresWebauthn ||
      row.grantable !== grantable ||
      !Array.isArray(row.permissions) ||
      row.permissions.length > 512 ||
      (role === 'SERVICE_ACCOUNT' ? row.permissions.length !== 0 : row.permissions.length === 0)
    )
      return null;
    const permissions: string[] = [];
    let prior = '';
    for (const p of row.permissions as unknown[]) {
      if (!permission(p) || p <= prior) return null;
      permissions.push(p);
      prior = p;
    }
    rows.push({
      role,
      rank: spec.rank,
      kind: spec.kind,
      staff,
      requiresMfa: staff,
      requiresWebauthn,
      grantable,
      permissions,
    });
  }
  return rows;
}

export async function readRoleMatrix(): Promise<Read<RoleDescription[]>> {
  try {
    const data = checkedRoleMatrix(
      await api<unknown>('/api/v1/admin/permissions', { expectedStatus: 200, cache: 'no-store' }),
    );
    return data === null
      ? {
          status: 'error',
          message:
            'The server returned an unconfirmed permission matrix. Reload before granting roles.',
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
      message: 'The permission matrix is unavailable. Reload before granting roles.',
    };
  }
}
