import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import { isUuid } from '@/lib/validate';
export const MODERATION_AUDIT_ACTIONS = [
  { value: 'moderation.decision.created', label: 'Decisions' },
  { value: 'moderation.decision.confirmed', label: 'Second-approver confirmations' },
  { value: 'moderation.appeal.decided', label: 'Appeal outcomes' },
  { value: 'moderation.case.escalate.accessed', label: 'Escalations' },
  { value: 'appeals.appeal.assign.accessed', label: 'Appeal assignments' },
] as const;
const actions = new Set<string>(MODERATION_AUDIT_ACTIONS.map((row) => row.value));
const outcomes = new Set(['ALLOWED', 'DENIED', 'FAILED']);
const actorTypes = new Set(['USER', 'STAFF', 'SERVICE', 'SYSTEM']);
export const AUDIT_DISPLAY_LIMIT = 50;
const NATIVE_LIMIT = AUDIT_DISPLAY_LIMIT + 1;
type Filters = {
  action: string;
  targetUserId?: string;
  actorId?: string;
  before?: string;
  beforeId?: string;
};
type Boundary = { before: string; beforeId: string };
export interface ModerationAuditRow {
  id: string;
  occurredAt: string;
  actorId: string;
  actorRoles: string[];
  action: string;
  outcome: string;
  targetUserId?: string;
  targetType?: string;
  targetId?: string;
  justification?: string;
  afterState: Record<string, unknown>;
}
type AuditPage = { items: ModerationAuditRow[]; nextBoundary: Boundary | null };
const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
const uuid = (raw: unknown): raw is string => typeof raw === 'string' && isUuid(raw);
const sameId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const instant = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(raw);
  if (!m || !Number.isFinite(Date.parse(raw)) || new Date(raw).toISOString().slice(0, 19) !== m[1])
    return null;
  return m[1] + '.' + (m[2] ?? '').padEnd(9, '0') + 'Z';
};
function validFilters(f: Filters) {
  return (
    actions.has(f.action) &&
    (f.targetUserId === undefined || uuid(f.targetUserId)) &&
    (f.actorId === undefined || uuid(f.actorId)) &&
    (f.before === undefined || instant(f.before) !== null) &&
    (f.beforeId === undefined || (f.before !== undefined && uuid(f.beforeId)))
  );
}
function stateObject(raw: unknown): Record<string, unknown> | null {
  const value = object(raw);
  if (!value) return null;
  // Native afterState is already authorized structured audit metadata, not a new evidence read.
  // Bound its representation before rendering and refuse an unserializable receipt.
  try {
    const text = JSON.stringify(value);
    if (text.length > 20_000) return null;
    return value;
  } catch {
    return null;
  }
}
export function checkedModerationAudit(raw: unknown, f: Filters): AuditPage | null {
  if (!validFilters(f) || !Array.isArray(raw) || raw.length > NATIVE_LIMIT) return null;
  const before = instant(f.before),
    boundary = before && f.beforeId ? before + f.beforeId.toLowerCase() : null;
  const rows: ModerationAuditRow[] = [],
    seen = new Set<string>();
  let prior: string | null = null;
  for (const value of raw as unknown[]) {
    const row = object(value),
      at = instant(row?.occurredAt),
      after = stateObject(row?.afterState);
    if (
      !row ||
      !uuid(row.id) ||
      seen.has(row.id.toLowerCase()) ||
      !uuid(row.actorId) ||
      !at ||
      typeof row.occurredAt !== 'string' ||
      row.action !== f.action ||
      typeof row.outcome !== 'string' ||
      !outcomes.has(row.outcome) ||
      typeof row.actorType !== 'string' ||
      !actorTypes.has(row.actorType) ||
      !Array.isArray(row.actorRoles) ||
      row.actorRoles.length > 12 ||
      row.actorRoles.some(
        (r: unknown) => typeof r !== 'string' || !/^[A-Z][A-Z0-9_]{0,31}$/.test(r),
      ) ||
      new Set(row.actorRoles).size !== row.actorRoles.length ||
      (row.targetUserId != null && !uuid(row.targetUserId)) ||
      (row.targetId != null && !uuid(row.targetId)) ||
      (row.targetType != null &&
        (typeof row.targetType !== 'string' || !/^[A-Z][A-Z0-9_]{0,31}$/.test(row.targetType))) ||
      (row.justification != null &&
        (typeof row.justification !== 'string' || [...row.justification].length > 500)) ||
      !after ||
      (f.actorId !== undefined && !sameId(row.actorId, f.actorId)) ||
      (f.targetUserId !== undefined &&
        (!uuid(row.targetUserId) || !sameId(row.targetUserId, f.targetUserId)))
    )
      return null;
    const key = at + row.id.toLowerCase();
    if (
      (prior !== null && key >= prior) ||
      (boundary ? key >= boundary : before !== null && at >= before)
    )
      return null;
    prior = key;
    seen.add(row.id.toLowerCase());
    rows.push({
      id: row.id,
      occurredAt: row.occurredAt,
      actorId: row.actorId,
      actorRoles: row.actorRoles as string[],
      action: f.action,
      outcome: row.outcome,
      ...(uuid(row.targetUserId) ? { targetUserId: row.targetUserId } : {}),
      ...(uuid(row.targetId) ? { targetId: row.targetId } : {}),
      ...(typeof row.targetType === 'string' ? { targetType: row.targetType } : {}),
      ...(typeof row.justification === 'string' ? { justification: row.justification } : {}),
      afterState: after,
    });
  }
  const items = rows.slice(0, AUDIT_DISPLAY_LIMIT),
    last = items.at(-1);
  return {
    items,
    nextBoundary:
      rows.length === NATIVE_LIMIT && last ? { before: last.occurredAt, beforeId: last.id } : null,
  };
}
export async function readModerationAudit(f: Filters): Promise<Read<AuditPage>> {
  if (!validFilters(f))
    return {
      status: 'error',
      message: 'The selected audit filters or paired row boundary are invalid.',
    };
  const query = new URLSearchParams({ action: f.action });
  for (const [key, value] of Object.entries({
    targetUserId: f.targetUserId,
    actorId: f.actorId,
    before: f.before,
    beforeId: f.beforeId,
    limit: String(NATIVE_LIMIT),
  }))
    if (value !== undefined) query.set(key, value);
  try {
    const data = checkedModerationAudit(
      await api<unknown>(`/api/v1/admin/audit?${query.toString()}`, {
        expectedStatus: 200,
        cache: 'no-store',
      }),
      f,
    );
    return data === null
      ? { status: 'error', message: 'The server returned an unconfirmed audit page. Try again.' }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'The audit history is unavailable. Try again.' };
  }
}
