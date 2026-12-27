import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import type { DecisionView } from '@/lib/types';
import { isUuid } from '@/lib/validate';
// Native DecisionEntity.Action history includes unsupported/legacy actions. This is a read filter,
// not the narrower set of actions the decision form is permitted to issue.
export const HISTORY_ACTIONS = [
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
] as const;
const actions = new Set<string>(HISTORY_ACTIONS);
const appealStatuses = new Set(['RECEIVED', 'IN_REVIEW', 'DECIDED']);
const appealOutcomes = new Set(['UPHELD', 'OVERTURNED', 'MODIFIED', 'INVALID']);
export const DECISIONS_PAGE_SIZE = 50;
type Filters = {
  action?: string;
  actorId?: string;
  subjectUserId?: string;
  since?: string;
  until?: string;
  ownActor?: string;
};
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
  const since = f.since === undefined ? undefined : instant(f.since),
    until = f.until === undefined ? undefined : instant(f.until);
  return (
    (f.action === undefined || actions.has(f.action)) &&
    (f.actorId === undefined || uuid(f.actorId)) &&
    (f.subjectUserId === undefined || uuid(f.subjectUserId)) &&
    (f.ownActor === undefined ||
      (uuid(f.ownActor) && f.actorId !== undefined && sameId(f.ownActor, f.actorId))) &&
    since !== null &&
    until !== null &&
    (!since || !until || since < until)
  );
}
export function checkedDecisionHistory(
  raw: unknown,
  filters: Filters,
  cursor?: string,
): { items: DecisionView[]; nextCursor: string | null } | null {
  const page = object(raw);
  if (
    !validFilters(filters) ||
    !page ||
    !Array.isArray(page.items) ||
    page.items.length > DECISIONS_PAGE_SIZE ||
    (page.nextCursor !== null &&
      (typeof page.nextCursor !== 'string' ||
        !/^[A-Za-z0-9_-]{1,2048}$/.test(page.nextCursor) ||
        page.nextCursor === cursor)) ||
    (page.totalCount !== null &&
      (typeof page.totalCount !== 'number' ||
        !Number.isSafeInteger(page.totalCount) ||
        page.totalCount < page.items.length))
  )
    return null;
  const items: DecisionView[] = [],
    seen = new Set<string>();
  let prior: string | null = null;
  const since = instant(filters.since),
    until = instant(filters.until);
  for (const value of page.items as unknown[]) {
    const row = object(value),
      created = instant(row?.createdAt),
      reversedAt = instant(row?.reversedAt);
    if (
      !row ||
      !uuid(row.decisionId) ||
      seen.has(row.decisionId.toLowerCase()) ||
      !uuid(row.caseId) ||
      typeof row.action !== 'string' ||
      !actions.has(row.action) ||
      typeof row.caseReason !== 'string' ||
      !/^[A-Z][A-Z0-9_]{0,47}$/.test(row.caseReason) ||
      typeof row.policyRule !== 'string' ||
      row.policyRule.trim().length === 0 ||
      [...row.policyRule].length > 120 ||
      typeof row.policyVersion !== 'number' ||
      !Number.isSafeInteger(row.policyVersion) ||
      row.policyVersion < 1 ||
      row.policyVersion > 2147483647 ||
      (row.subjectUserId != null && !uuid(row.subjectUserId)) ||
      (row.decidedBy != null && !uuid(row.decidedBy)) ||
      typeof row.decidedByYou !== 'boolean' ||
      (row.decidedByYou && !uuid(row.decidedBy)) ||
      !created ||
      typeof row.createdAt !== 'string' ||
      typeof row.reversed !== 'boolean' ||
      (row.reversed ? !reversedAt || reversedAt < created : row.reversedAt != null) ||
      typeof row.requiresConfirmation !== 'boolean' ||
      typeof row.confirmed !== 'boolean' ||
      typeof row.legacyUnsupportedQuarantine !== 'boolean' ||
      (row.action === 'COMMUNITY_QUARANTINE'
        ? row.requiresConfirmation === row.legacyUnsupportedQuarantine
        : row.legacyUnsupportedQuarantine ||
          row.requiresConfirmation !==
            ['PERMANENT_BAN', 'LAW_ENFORCEMENT_REFERRAL'].includes(row.action)) ||
      (filters.action !== undefined && row.action !== filters.action) ||
      (filters.subjectUserId !== undefined &&
        (!uuid(row.subjectUserId) || !sameId(row.subjectUserId, filters.subjectUserId))) ||
      (filters.actorId !== undefined &&
        (!uuid(row.decidedBy) || !sameId(row.decidedBy, filters.actorId))) ||
      (filters.ownActor !== undefined && !row.decidedByYou) ||
      (since && created < since) ||
      (until && created >= until)
    )
      return null;
    const key = created + row.decisionId.toLowerCase();
    if (prior !== null && key >= prior) return null;
    prior = key;
    seen.add(row.decisionId.toLowerCase());
    let appeal: DecisionView['appeal'];
    if (row.appeal != null) {
      const a = object(row.appeal);
      if (
        !a ||
        !uuid(a.appealId) ||
        typeof a.status !== 'string' ||
        !appealStatuses.has(a.status) ||
        (a.status === 'DECIDED'
          ? typeof a.outcome !== 'string' || !appealOutcomes.has(a.outcome)
          : a.outcome != null)
      )
        return null;
      appeal = {
        appealId: a.appealId,
        status: a.status,
        ...(typeof a.outcome === 'string' ? { outcome: a.outcome } : {}),
      };
    }
    // Only native visible metadata. No withheld reviewer or report/content evidence is reconstructed.
    items.push({
      decisionId: row.decisionId,
      caseId: row.caseId,
      action: row.action,
      caseReason: row.caseReason,
      policyRule: row.policyRule,
      policyVersion: row.policyVersion,
      ...(uuid(row.subjectUserId) ? { subjectUserId: row.subjectUserId } : {}),
      ...(uuid(row.decidedBy) ? { decidedBy: row.decidedBy } : {}),
      decidedByYou: row.decidedByYou,
      createdAt: row.createdAt,
      reversed: row.reversed,
      ...(typeof row.reversedAt === 'string' ? { reversedAt: row.reversedAt } : {}),
      requiresConfirmation: row.requiresConfirmation,
      confirmed: row.confirmed,
      legacyUnsupportedQuarantine: row.legacyUnsupportedQuarantine,
      ...(appeal ? { appeal } : {}),
    });
  }
  return { items, nextCursor: page.nextCursor };
}
export async function readDecisionHistory(
  filters: Filters,
  cursor?: string,
): Promise<Read<{ items: DecisionView[]; nextCursor: string | null }>> {
  if (!validFilters(filters))
    return { status: 'error', message: 'The selected decision filters are invalid.' };
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries({
    action: filters.action,
    actorId: filters.actorId,
    subjectUserId: filters.subjectUserId,
    since: filters.since,
    until: filters.until,
    cursor,
    limit: String(DECISIONS_PAGE_SIZE),
  }))
    if (value !== undefined) query.set(key, value);
  try {
    const data = checkedDecisionHistory(
      await api<unknown>(`/api/v1/moderation/decisions?${query.toString()}`, {
        expectedStatus: 200,
        cache: 'no-store',
      }),
      filters,
      cursor,
    );
    return data === null
      ? { status: 'error', message: 'The server returned an unconfirmed decision page. Try again.' }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      if (error.status === 404) return { status: 'not-found' };
      const fields = error.fieldErrors.map((field) => field.message).join(' ');
      return {
        status: 'error',
        message: fields ? error.message + ' ' + fields : error.message,
        requestId: error.requestId,
      };
    }
    return { status: 'error', message: 'The decision history is unavailable. Try again.' };
  }
}
