import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import type { Approval, ApprovalStatus } from '@/lib/types';
import { isUuid } from '@/lib/validate';
import { pendingApproval } from './approval-receipt';

export const APPROVAL_STATUSES: readonly ApprovalStatus[] = [
  'PENDING',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
  'EXPIRED',
];
const statuses = new Set<string>(APPROVAL_STATUSES);
const LIMIT = 50;
type Filters = { status?: string; targetUserId?: string };
type ApprovalPage = { items: Approval[]; nextCursor: string | null };
const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
const uuid = (v: unknown): v is string => typeof v === 'string' && isUuid(v);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const validCursor = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9_-]{1,2048}$/.test(v);
const instant = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(raw);
  if (!m || !Number.isFinite(Date.parse(raw)) || new Date(raw).toISOString().slice(0, 19) !== m[1])
    return null;
  return m[1] + '.' + (m[2] ?? '').padEnd(9, '0') + 'Z';
};
function validFilters(f: Filters, cursor?: string) {
  return (
    (f.status === undefined || statuses.has(f.status)) &&
    (f.targetUserId === undefined || uuid(f.targetUserId)) &&
    (cursor === undefined || validCursor(cursor))
  );
}

function checkedApproval(raw: unknown): Approval | null {
  const row = object(raw);
  if (!row || typeof row.status !== 'string' || !statuses.has(row.status)) return null;
  const created = instant(row.createdAt),
    expires = instant(row.expiresAt);
  const decided = instant(row.decidedAt),
    executed = instant(row.executedAt);
  // The historical action/scope/identity contract is the same as the pending action preflight.
  const base = pendingApproval({
    ...row,
    status: 'PENDING',
    deciderId: null,
    decidedAt: null,
    decisionNote: null,
    executedAt: null,
  });
  if (
    !base ||
    !created ||
    !expires ||
    same(base.requesterId, base.targetUserId) ||
    Date.parse(expires) - Date.parse(created) !== 86_400_000 ||
    created.slice(23) !== expires.slice(23) ||
    [...base.justification].length > 500 ||
    (base.grantExpiresAt != null && !instant(base.grantExpiresAt))
  )
    return null;
  if (row.status === 'PENDING' || row.status === 'EXPIRED') {
    if (
      row.deciderId != null ||
      row.decidedAt != null ||
      row.decisionNote != null ||
      row.executedAt != null
    )
      return null;
  } else {
    if (
      !decided ||
      decided < created ||
      decided >= expires ||
      typeof row.decisionNote !== 'string' ||
      !row.decisionNote.trim() ||
      [...row.decisionNote].length > 500
    )
      return null;
    if (row.status === 'CANCELLED') {
      if (row.deciderId != null || row.executedAt != null) return null;
    } else {
      if (!uuid(row.deciderId) || same(row.deciderId, base.requesterId)) return null;
      if (row.status === 'APPROVED') {
        if (same(row.deciderId, base.targetUserId) || executed !== decided) return null;
      } else if (row.executedAt != null) return null;
    }
  }
  // Existing visible metadata only; no payload, state-change or role authority inferred.
  return {
    id: base.id,
    action: base.action,
    scope: base.scope,
    targetUserId: base.targetUserId,
    ...(base.role != null ? { role: base.role } : {}),
    ...(base.grantExpiresAt != null ? { grantExpiresAt: base.grantExpiresAt } : {}),
    requesterId: base.requesterId,
    justification: base.justification,
    status: row.status as ApprovalStatus,
    createdAt: base.createdAt,
    expiresAt: base.expiresAt,
    ...(uuid(row.deciderId) ? { deciderId: row.deciderId } : {}),
    ...(typeof row.decidedAt === 'string' ? { decidedAt: row.decidedAt } : {}),
    ...(typeof row.decisionNote === 'string' ? { decisionNote: row.decisionNote } : {}),
    ...(typeof row.executedAt === 'string' ? { executedAt: row.executedAt } : {}),
  };
}

export function checkedApprovalList(
  raw: unknown,
  f: Filters,
  cursor?: string,
): ApprovalPage | null {
  const page = object(raw);
  if (
    !validFilters(f, cursor) ||
    !page ||
    !Array.isArray(page.items) ||
    page.items.length > LIMIT ||
    page.totalCount !== null ||
    (page.nextCursor !== null && (!validCursor(page.nextCursor) || page.nextCursor === cursor))
  )
    return null;
  const items: Approval[] = [],
    seen = new Set<string>();
  let prior: string | null = null;
  for (const value of page.items as unknown[]) {
    const row = checkedApproval(value);
    if (
      !row ||
      seen.has(row.id.toLowerCase()) ||
      (f.status !== undefined && row.status !== f.status) ||
      (f.targetUserId !== undefined && !same(row.targetUserId, f.targetUserId))
    )
      return null;
    // ApprovalStore orders date_trunc('milliseconds', created_at) then UUID.
    const key = new Date(row.createdAt).toISOString() + row.id.toLowerCase();
    if (prior !== null && key >= prior) return null;
    seen.add(row.id.toLowerCase());
    prior = key;
    items.push(row);
  }
  return { items, nextCursor: page.nextCursor };
}
export async function readApprovalList(
  filters: Filters,
  cursor?: string,
): Promise<Read<ApprovalPage>> {
  if (!validFilters(filters, cursor))
    return {
      status: 'error',
      message: 'The selected approval filters or page cursor are invalid.',
    };
  const query = new URLSearchParams({ limit: String(LIMIT) });
  for (const [key, value] of Object.entries({ ...filters, cursor }))
    if (value !== undefined) query.set(key, value);
  try {
    const data = checkedApprovalList(
      await api<unknown>('/api/v1/admin/approvals?' + query.toString(), {
        expectedStatus: 200,
        cache: 'no-store',
      }),
      filters,
      cursor,
    );
    return data
      ? { status: 'ok', data }
      : {
          status: 'error',
          message: 'The server returned an unconfirmed approval page. Try again.',
        };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'The approval list is unavailable. Try again.' };
  }
}
