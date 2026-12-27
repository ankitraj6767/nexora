import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import { isUuid } from '@/lib/validate';

const LIMIT = 20;
type Outcome = 'ALLOWED' | 'DENIED' | 'FAILED';
const outcomes = new Set<Outcome>(['ALLOWED', 'DENIED', 'FAILED']);
const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
const uuid = (raw: unknown): raw is string => typeof raw === 'string' && isUuid(raw);
const instant = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(raw);
  if (
    !match ||
    !Number.isFinite(Date.parse(raw)) ||
    new Date(raw).toISOString().slice(0, 19) !== match[1]
  )
    return null;
  return match[1] + '.' + (match[2] ?? '').padEnd(9, '0') + 'Z';
};
export interface AccountAuditPreview {
  id: string;
  occurredAt: string;
  actorId: string;
  action: string;
  outcome: Outcome;
  justification?: string;
}
/** AuditWriter filters exact target_user_id and sorts occurred_at DESC, id DESC. */
export function checkedAccountAudit(raw: unknown, userId: string): AccountAuditPreview[] | null {
  if (!uuid(userId) || !Array.isArray(raw) || raw.length > LIMIT) return null;
  const rows: AccountAuditPreview[] = [];
  const seen = new Set<string>();
  let previous: string | null = null;
  for (const value of raw as unknown[]) {
    const row = object(value),
      occurred = instant(row?.occurredAt);
    if (
      !row ||
      !uuid(row.id) ||
      seen.has(row.id.toLowerCase()) ||
      !uuid(row.actorId) ||
      !uuid(row.targetUserId) ||
      row.targetUserId.toLowerCase() !== userId.toLowerCase() ||
      !occurred ||
      typeof row.occurredAt !== 'string' ||
      typeof row.action !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/.test(row.action) ||
      typeof row.outcome !== 'string' ||
      !outcomes.has(row.outcome as Outcome) ||
      (row.justification != null &&
        (typeof row.justification !== 'string' || [...row.justification].length > 500))
    )
      return null;
    const key = occurred + row.id.toLowerCase();
    if (previous !== null && key >= previous) return null;
    previous = key;
    seen.add(row.id.toLowerCase());
    // This preview deliberately never projects before/after, raw contact, roles, or additional evidence.
    rows.push({
      id: row.id,
      occurredAt: row.occurredAt,
      actorId: row.actorId,
      action: row.action,
      outcome: row.outcome as Outcome,
      ...(typeof row.justification === 'string' ? { justification: row.justification } : {}),
    });
  }
  return rows;
}
export async function readAccountAudit(userId: string): Promise<Read<AccountAuditPreview[]>> {
  if (!uuid(userId)) return { status: 'error', message: 'The selected account is not confirmed.' };
  const query = new URLSearchParams({ targetUserId: userId, limit: String(LIMIT) });
  try {
    const data = checkedAccountAudit(
      await api<unknown>(`/api/v1/admin/audit?${query.toString()}`, {
        expectedStatus: 200,
        cache: 'no-store',
      }),
      userId,
    );
    return data === null
      ? {
          status: 'error',
          message: 'The server returned an unconfirmed account audit read. Try again.',
        }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'We could not reach the API. Try again.' };
  }
}
