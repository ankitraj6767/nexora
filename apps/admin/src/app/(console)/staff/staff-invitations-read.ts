import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { GRANT_MAX_DAYS, INVITATION_TTL_DAYS } from '@/lib/limits';
import type { Read } from '@/lib/read';
import type { Role, StaffInvitation, StaffInvitationStatus } from '@/lib/types';
import { isUuid } from '@/lib/validate';
type Filter = 'PENDING' | 'ACCEPTED' | 'REVOKED';
const LIMIT = 100;
const roles = new Set<Role>([
  'SUPPORT',
  'MODERATOR',
  'SENIOR_MODERATOR',
  'TRUST_SAFETY_ADMIN',
  'ANALYST',
  'OPERATIONS_ADMIN',
  'ADMIN',
]);
const statuses = new Set<StaffInvitationStatus>(['PENDING', 'EXPIRED', 'ACCEPTED', 'REVOKED']);
const approvalRoles = new Set<Role>(['TRUST_SAFETY_ADMIN', 'ADMIN']);
const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
const uuid = (raw: unknown): raw is string => typeof raw === 'string' && isUuid(raw);
const instant = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(raw);
  if (!m || !Number.isFinite(Date.parse(raw)) || new Date(raw).toISOString().slice(0, 19) !== m[1])
    return null;
  return m[1] + '.' + (m[2] ?? '').padEnd(9, '0') + 'Z';
};
/** Native hint is first UTF-16 char, three bullets, @ and domain, truncated to 80. Never a full address. */
const maskedHint = (raw: unknown): raw is string =>
  typeof raw === 'string' &&
  raw.length >= 6 &&
  raw.length <= 80 &&
  raw.charCodeAt(0) > 32 &&
  raw.charCodeAt(0) !== 127 &&
  !raw.startsWith('@') &&
  raw.startsWith('•••@', 1) &&
  !/[\s@]/.test(raw.slice(5)) &&
  [...raw.slice(5)].every((ch) => ch.charCodeAt(0) > 32 && ch.charCodeAt(0) !== 127);

export function checkedStaffInvitations(raw: unknown, filter?: Filter): StaffInvitation[] | null {
  if (!Array.isArray(raw) || raw.length > LIMIT) return null;
  const seen = new Set<string>(),
    rows: StaffInvitation[] = [];
  let previous: string | null = null;
  for (const value of raw as unknown[]) {
    const row = object(value),
      created = instant(row?.createdAt),
      expiry = instant(row?.expiresAt),
      grantExpiry = instant(row?.grantExpiresAt),
      accepted = instant(row?.acceptedAt),
      revoked = instant(row?.revokedAt);
    if (
      !row ||
      !uuid(row.id) ||
      seen.has(row.id.toLowerCase()) ||
      !uuid(row.invitedBy) ||
      !maskedHint(row.emailHint) ||
      typeof row.role !== 'string' ||
      !roles.has(row.role as Role) ||
      typeof row.status !== 'string' ||
      !statuses.has(row.status as StaffInvitationStatus) ||
      (filter === 'PENDING'
        ? row.status !== 'PENDING' && row.status !== 'EXPIRED'
        : filter !== undefined && row.status !== filter) ||
      typeof row.justification !== 'string' ||
      row.justification.trim().length === 0 ||
      [...row.justification].length > 500 ||
      !created ||
      !expiry ||
      typeof row.createdAt !== 'string' ||
      typeof row.expiresAt !== 'string' ||
      Date.parse(expiry) - Date.parse(created) !== INVITATION_TTL_DAYS * 86_400_000 ||
      (row.grantExpiresAt != null &&
        (!grantExpiry ||
          grantExpiry < created ||
          Date.parse(grantExpiry) - Date.parse(created) > GRANT_MAX_DAYS * 86_400_000))
    )
      return null;
    if (row.status === 'ACCEPTED') {
      if (
        !accepted ||
        accepted < created ||
        accepted > expiry ||
        (grantExpiry && accepted > grantExpiry) ||
        !uuid(row.acceptedUserId) ||
        row.acceptedUserId.toLowerCase() === row.invitedBy.toLowerCase() ||
        row.revokedAt != null ||
        (approvalRoles.has(row.role as Role) ? !uuid(row.approvalId) : row.approvalId != null)
      )
        return null;
    } else if (
      row.acceptedAt != null ||
      row.acceptedUserId != null ||
      row.approvalId != null ||
      (row.status === 'REVOKED' ? !revoked || revoked < created : row.revokedAt != null)
    )
      return null;
    const key = created + row.id.toLowerCase();
    if (previous !== null && key >= previous) return null;
    previous = key;
    seen.add(row.id.toLowerCase());
    rows.push({
      id: row.id,
      emailHint: row.emailHint,
      role: row.role as Role,
      invitedBy: row.invitedBy,
      justification: row.justification,
      status: row.status as StaffInvitationStatus,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      ...(typeof row.grantExpiresAt === 'string' ? { grantExpiresAt: row.grantExpiresAt } : {}),
      ...(typeof row.acceptedAt === 'string' ? { acceptedAt: row.acceptedAt } : {}),
      ...(uuid(row.acceptedUserId) ? { acceptedUserId: row.acceptedUserId } : {}),
      ...(uuid(row.approvalId) ? { approvalId: row.approvalId } : {}),
      ...(typeof row.revokedAt === 'string' ? { revokedAt: row.revokedAt } : {}),
    });
  }
  return rows;
}
export async function readStaffInvitations(filter?: Filter): Promise<Read<StaffInvitation[]>> {
  const query = filter ? '?' + new URLSearchParams({ status: filter }).toString() : '';
  try {
    const data = checkedStaffInvitations(
      await api<unknown>(`/api/v1/admin/staff/invitations${query}`, {
        expectedStatus: 200,
        cache: 'no-store',
      }),
      filter,
    );
    return data === null
      ? {
          status: 'error',
          message:
            'The server returned an unconfirmed invitation list. Reload before managing invitations.',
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
      message: 'The invitation list is unavailable. Reload before managing invitations.',
    };
  }
}
