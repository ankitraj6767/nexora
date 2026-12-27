import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { isUuid } from '@/lib/validate';

export const PEEK_LIMIT = 50;
const AUDIT_LIMIT = 20;
const QUEUES = new Set([
  'SEV_CRITICAL',
  'MINOR_SAFETY',
  'SEV_HIGH',
  'SEV_STANDARD',
  'SEV_LOW',
  'COMMUNITY_ESCALATION',
  'ACCOUNT_SECURITY',
  'LEGAL_ORDERS',
  'IP_LEGAL',
  'LOW_CREDIBILITY',
  'APPEALS',
  'QUALITY_SAMPLE',
]);
const AUDIT_ACTIONS = [
  'moderation.decision.created',
  'moderation.decision.confirmed',
  'moderation.appeal.decided',
] as const;
type AuditAction = (typeof AUDIT_ACTIONS)[number];
const DECISION_KINDS = new Set([
  'NO_ACTION',
  'EDUCATIONAL_NOTICE',
  'CONTENT_LABEL_SENSITIVE',
  'CONTENT_LABEL_AGE_RESTRICTED',
  'CONTENT_REACH_LIMIT',
  'CONTENT_REMOVAL',
  'WARNING',
  'FEATURE_RESTRICTION',
  'TEMPORARY_SUSPENSION',
  'PERMANENT_BAN',
  'CLUSTER_ENFORCEMENT',
  'COMMUNITY_QUARANTINE',
  'COMMUNITY_REMOVAL',
  'GEO_RESTRICTION',
  'LAW_ENFORCEMENT_REFERRAL',
]);
const APPEAL_OUTCOMES = new Set(['UPHELD', 'OVERTURNED', 'MODIFIED', 'INVALID']);
const NATIVE_READ = { expectedStatus: 200, cache: 'no-store' } as const;

type Section<T> = { status: 'ready'; value: T } | { status: 'denied' } | { status: 'unavailable' };
async function section<T>(path: string, parse: (raw: unknown) => T | null): Promise<Section<T>> {
  try {
    const value = parse(await api<unknown>(path, NATIVE_READ));
    return value !== null ? { status: 'ready', value } : { status: 'unavailable' };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'denied' };
    }
    return { status: 'unavailable' };
  }
}
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function uuid(raw: unknown): raw is string {
  return typeof raw === 'string' && isUuid(raw);
}
function count(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0;
}
function instant(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(raw) &&
    Number.isFinite(Date.parse(raw)) &&
    new Date(raw).toISOString().slice(0, 19) === raw.slice(0, 19)
  );
}
function instantKey(iso: string): string {
  return iso.slice(0, 19) + '.' + iso.slice(19, -1).replace(/^\./, '').padEnd(9, '0');
}
function category(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[A-Z][A-Z0-9_]{0,47}$/.test(raw);
}
function queueNames(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length > QUEUES.size) return null;
  const names = new Set<string>();
  for (const value of raw as unknown[]) {
    const queue = object(value);
    if (
      !queue ||
      typeof queue.queueName !== 'string' ||
      !QUEUES.has(queue.queueName) ||
      names.has(queue.queueName) ||
      !count(queue.depth) ||
      !count(queue.overdue) ||
      queue.overdue > queue.depth ||
      !count(queue.hourlyCeiling) ||
      queue.hourlyCeiling === 0
    )
      return null;
    names.add(queue.queueName);
  }
  return [...names];
}
export interface EscalatedCase {
  caseId: string;
  queueName: string;
  reason: string;
  severity: number;
  slaDeadline: string;
}
type Peek = { rows: EscalatedCase[]; more: boolean };
export function checkedEscalatedPage(raw: unknown, queue: string): Peek | null {
  const page = object(raw);
  if (
    !page ||
    !Array.isArray(page.items) ||
    page.items.length > PEEK_LIMIT ||
    (page.nextCursor !== null &&
      (typeof page.nextCursor !== 'string' || !/^[A-Za-z0-9_-]{1,2048}$/.test(page.nextCursor))) ||
    (page.totalCount !== null && (!count(page.totalCount) || page.totalCount < page.items.length))
  )
    return null;
  const seen = new Set<string>(),
    rows: EscalatedCase[] = [];
  for (const value of page.items as unknown[]) {
    const row = object(value);
    if (
      !row ||
      !uuid(row.caseId) ||
      seen.has(row.caseId.toLowerCase()) ||
      row.queueName !== queue ||
      typeof row.escalated !== 'boolean' ||
      (row.status !== 'OPEN' && row.status !== 'REOPENED') ||
      !category(row.reason) ||
      !count(row.severity) ||
      row.severity < 1 ||
      row.severity > 5 ||
      !count(row.priorityScore) ||
      row.priorityScore > 100 ||
      !count(row.distinctReporters) ||
      typeof row.overdue !== 'boolean' ||
      !instant(row.slaDeadline) ||
      !instant(row.createdAt) ||
      instantKey(row.slaDeadline) < instantKey(row.createdAt) ||
      (row.targetType == null
        ? row.targetId != null
        : !category(row.targetType) || !uuid(row.targetId))
    )
      return null;
    seen.add(row.caseId.toLowerCase());
    rows.push({
      caseId: row.caseId,
      queueName: queue,
      reason: row.reason,
      severity: row.severity,
      slaDeadline: row.slaDeadline,
    });
  }
  return { rows, more: page.nextCursor !== null };
}
type Partial = { accessLimited: boolean; unavailable: boolean };
export type EscalationsRead =
  | ({ status: 'ready'; rows: EscalatedCase[]; more: boolean } & Partial)
  | { status: 'denied' }
  | { status: 'unavailable' }
  | { status: 'not-visible' };
export async function readEscalatedCases(): Promise<EscalationsRead> {
  const queues = await section('/api/v1/moderation/queues', queueNames);
  if (queues.status !== 'ready') return { status: queues.status };
  const peeks: Section<Peek>[] = [];
  // Bounded fan-out, existing authorized queue names only; denied queue names/counts are never displayed.
  for (let i = 0; i < queues.value.length; i += 4) {
    peeks.push(
      ...(await Promise.all(
        queues.value
          .slice(i, i + 4)
          .map((queue) =>
            section(
              `/api/v1/moderation/queues/${encodeURIComponent(queue)}/cases?only=ESCALATED&limit=${PEEK_LIMIT}`,
              (raw) => checkedEscalatedPage(raw, queue),
            ),
          ),
      )),
    );
  }
  const ready = peeks.flatMap((p) => (p.status === 'ready' ? [p.value] : []));
  const accessLimited = peeks.some((p) => p.status === 'denied');
  let unavailable = peeks.some((p) => p.status === 'unavailable');
  if (ready.length === 0 && peeks.length > 0)
    return { status: unavailable ? 'unavailable' : 'not-visible' };
  const all = ready.flatMap((p) => p.rows);
  const counts = new Map<string, number>();
  for (const row of all) {
    const id = row.caseId.toLowerCase();
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const rows = all.filter((row) => counts.get(row.caseId.toLowerCase()) === 1);
  // A case may move queues between their independent reads. Never offer a conflicting queue link.
  if (rows.length !== all.length) unavailable = true;
  return { status: 'ready', rows, more: ready.some((p) => p.more), accessLimited, unavailable };
}

export interface DecisionActivity {
  id: string;
  actorId: string;
  occurredAt: string;
  action: AuditAction;
  targetType: 'MODERATION_CASE' | 'MODERATION_DECISION' | 'MODERATION_APPEAL';
  targetId: string;
  targetUserId?: string;
  justification?: string;
  detail: string;
}
export function checkedDecisionActivity(
  raw: unknown,
  action: AuditAction,
): DecisionActivity[] | null {
  if (!Array.isArray(raw) || raw.length > AUDIT_LIMIT) return null;
  const rows: DecisionActivity[] = [];
  const seen = new Set<string>();
  for (const value of raw as unknown[]) {
    const entry = object(value),
      after = object(entry?.afterState);
    if (
      !entry ||
      !after ||
      !uuid(entry.id) ||
      seen.has(entry.id.toLowerCase()) ||
      !uuid(entry.actorId) ||
      entry.actorType !== 'STAFF' ||
      entry.action !== action ||
      entry.outcome !== 'ALLOWED' ||
      !uuid(entry.targetId) ||
      !instant(entry.occurredAt) ||
      (entry.targetUserId != null && !uuid(entry.targetUserId)) ||
      (entry.justification != null && typeof entry.justification !== 'string')
    )
      return null;
    let targetType: DecisionActivity['targetType'], detail: string;
    if (action === 'moderation.decision.created') {
      if (
        entry.targetType !== 'MODERATION_CASE' ||
        typeof after.action !== 'string' ||
        !DECISION_KINDS.has(after.action)
      )
        return null;
      targetType = 'MODERATION_CASE';
      detail = after.action;
    } else if (action === 'moderation.decision.confirmed') {
      if (
        entry.targetType !== 'MODERATION_DECISION' ||
        after.confirmed !== true ||
        after.confirmedBy !== entry.actorId
      )
        return null;
      targetType = 'MODERATION_DECISION';
      detail = 'Second approval recorded';
    } else {
      if (
        entry.targetType !== 'MODERATION_APPEAL' ||
        typeof after.outcome !== 'string' ||
        !APPEAL_OUTCOMES.has(after.outcome) ||
        typeof after.decisionReversed !== 'boolean'
      )
        return null;
      targetType = 'MODERATION_APPEAL';
      detail = after.outcome;
    }
    seen.add(entry.id.toLowerCase());
    rows.push({
      id: entry.id,
      actorId: entry.actorId,
      occurredAt: entry.occurredAt,
      action,
      targetType,
      targetId: entry.targetId,
      ...(typeof entry.targetUserId === 'string' ? { targetUserId: entry.targetUserId } : {}),
      ...(typeof entry.justification === 'string' ? { justification: entry.justification } : {}),
      detail,
    });
  }
  return rows;
}
export type ActivityRead =
  | ({ status: 'ready'; rows: DecisionActivity[] } & Partial)
  | { status: 'denied' }
  | { status: 'unavailable' };
export async function readDecisionActivity(): Promise<ActivityRead> {
  const reads = await Promise.all(
    AUDIT_ACTIONS.map((action) =>
      section(
        `/api/v1/admin/audit?action=${encodeURIComponent(action)}&limit=${AUDIT_LIMIT}`,
        (raw) => checkedDecisionActivity(raw, action),
      ),
    ),
  );
  const ready = reads.flatMap((r) => (r.status === 'ready' ? [r.value] : []));
  const accessLimited = reads.some((r) => r.status === 'denied');
  let unavailable = reads.some((r) => r.status === 'unavailable');
  if (ready.length === 0) return { status: unavailable ? 'unavailable' : 'denied' };
  const all = ready.flat();
  const ids = new Map<string, number>();
  for (const row of all) {
    const id = row.id.toLowerCase();
    ids.set(id, (ids.get(id) ?? 0) + 1);
  }
  const rows = all.filter((row) => ids.get(row.id.toLowerCase()) === 1);
  if (rows.length !== all.length) unavailable = true;
  rows.sort(
    (a, b) =>
      instantKey(b.occurredAt).localeCompare(instantKey(a.occurredAt)) || b.id.localeCompare(a.id),
  );
  return { status: 'ready', rows: rows.slice(0, 30), accessLimited, unavailable };
}
