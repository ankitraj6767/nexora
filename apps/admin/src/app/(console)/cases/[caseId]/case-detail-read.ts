import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import {
  CASE_STATUSES,
  LIST_TARGET_TYPES,
  type CaseDetail,
  type CaseSummary,
  type SubjectContext,
  type PriorDecision,
  type ReportedDetail,
} from '@/lib/types';
import { isUuid } from '@/lib/validate';
import { HISTORY_ACTIONS } from '../../moderation-history/decision-history-read';

type CheckedCaseDetail = Omit<CaseDetail, 'summary' | 'subject'> & {
  summary: Omit<CaseSummary, 'targetType' | 'targetId'> & {
    targetType: string | null;
    targetId: string | null;
  };
  subject?: Omit<SubjectContext, 'handle'> & { handle?: string };
};
const statuses = new Set<string>(CASE_STATUSES);
const targets = new Set<string>([...LIST_TARGET_TYPES, 'CONVERSATION']);
const actions = new Set<string>(HISTORY_ACTIONS);
const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
const uuid = (v: unknown): v is string => typeof v === 'string' && isUuid(v);
const count = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 2147483647;
const category = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max && /^[A-Z][A-Z0-9_]*$/.test(v);
const instant = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(raw);
  if (!m || !Number.isFinite(Date.parse(raw)) || new Date(raw).toISOString().slice(0, 19) !== m[1])
    return null;
  return m[1] + '.' + (m[2] ?? '').padEnd(9, '0') + 'Z';
};
const handle = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9_.]{1,32}$/.test(v);
export function checkedCaseDetail(raw: unknown, caseId: string): CheckedCaseDetail | null {
  const d = object(raw),
    s = object(d?.summary);
  const created = instant(s?.createdAt),
    due = instant(s?.slaDeadline);
  if (
    !uuid(caseId) ||
    !d ||
    !s ||
    !uuid(s.caseId) ||
    s.caseId.toLowerCase() !== caseId.toLowerCase() ||
    !category(s.reason, 48) ||
    !category(s.queueName, 48) ||
    !count(s.severity) ||
    s.severity < 1 ||
    s.severity > 5 ||
    !count(s.priorityScore) ||
    s.priorityScore > 100 ||
    typeof s.escalated !== 'boolean' ||
    typeof s.status !== 'string' ||
    !statuses.has(s.status) ||
    !count(s.distinctReporters) ||
    !created ||
    !due ||
    due < created ||
    typeof s.createdAt !== 'string' ||
    typeof s.slaDeadline !== 'string' ||
    typeof s.overdue !== 'boolean' ||
    (s.targetType == null
      ? s.targetId != null
      : typeof s.targetType !== 'string' || !targets.has(s.targetType) || !uuid(s.targetId)) ||
    (d.policyVersion != null && (!count(d.policyVersion) || d.policyVersion === 0)) ||
    (d.minimumRole != null && !category(d.minimumRole, 32)) ||
    typeof d.assignedToYou !== 'boolean' ||
    !Array.isArray(d.reports) ||
    !Array.isArray(d.priorDecisions)
  )
    return null;
  const reports: ReportedDetail[] = [];
  let previous: string | null = null;
  for (const value of d.reports as unknown[]) {
    const r = object(value),
      at = instant(r?.createdAt);
    if (
      !r ||
      !category(r.reason, 48) ||
      typeof r.withdrawn !== 'boolean' ||
      !at ||
      typeof r.createdAt !== 'string' ||
      (r.detail != null && (typeof r.detail !== 'string' || [...r.detail].length > 2000)) ||
      (previous !== null && at < previous)
    )
      return null;
    previous = at;
    // Reporter identity and other raw metadata are never projected, even on an unexpected response.
    reports.push({
      reason: r.reason,
      withdrawn: r.withdrawn,
      createdAt: r.createdAt,
      ...(typeof r.detail === 'string' ? { detail: r.detail } : {}),
    });
  }
  let subject: CheckedCaseDetail['subject'];
  if (d.subject != null) {
    const r = object(d.subject);
    if (
      !r ||
      !uuid(r.userId) ||
      (r.handle != null && !handle(r.handle)) ||
      typeof r.activeStrikeWeight !== 'number' ||
      !Number.isFinite(r.activeStrikeWeight) ||
      r.activeStrikeWeight < 0 ||
      !count(r.visibleStrikes) ||
      r.visibleStrikes > 10 ||
      !count(r.priorCases) ||
      r.priorCases > 25 ||
      !count(r.distinctRecentReporters)
    )
      return null;
    subject = {
      userId: r.userId,
      ...(handle(r.handle) ? { handle: r.handle } : {}),
      activeStrikeWeight: r.activeStrikeWeight,
      visibleStrikes: r.visibleStrikes,
      priorCases: r.priorCases,
      distinctRecentReporters: r.distinctRecentReporters,
    };
  }
  const decisions: PriorDecision[] = [],
    seen = new Set<string>();
  previous = null;
  for (const value of d.priorDecisions as unknown[]) {
    const r = object(value),
      at = instant(r?.createdAt);
    if (
      !r ||
      !uuid(r.decisionId) ||
      seen.has(r.decisionId.toLowerCase()) ||
      typeof r.action !== 'string' ||
      !actions.has(r.action) ||
      typeof r.policyRule !== 'string' ||
      !r.policyRule.trim() ||
      [...r.policyRule].length > 120 ||
      typeof r.reversed !== 'boolean' ||
      !at ||
      typeof r.createdAt !== 'string' ||
      (previous !== null && at > previous) ||
      [r.requiresConfirmation, r.confirmed, r.legacyUnsupportedQuarantine].some(
        (v) => v !== undefined && typeof v !== 'boolean',
      ) ||
      (r.legacyUnsupportedQuarantine === true && r.action !== 'COMMUNITY_QUARANTINE')
    )
      return null;
    seen.add(r.decisionId.toLowerCase());
    previous = at;
    decisions.push({
      decisionId: r.decisionId,
      action: r.action,
      policyRule: r.policyRule,
      reversed: r.reversed,
      createdAt: r.createdAt,
      ...(typeof r.requiresConfirmation === 'boolean'
        ? { requiresConfirmation: r.requiresConfirmation }
        : {}),
      ...(typeof r.confirmed === 'boolean' ? { confirmed: r.confirmed } : {}),
      ...(typeof r.legacyUnsupportedQuarantine === 'boolean'
        ? { legacyUnsupportedQuarantine: r.legacyUnsupportedQuarantine }
        : {}),
    });
  }
  return {
    summary: {
      caseId: s.caseId,
      reason: s.reason,
      severity: s.severity,
      queueName: s.queueName,
      priorityScore: s.priorityScore,
      escalated: s.escalated,
      status: s.status,
      targetType: typeof s.targetType === 'string' ? s.targetType : null,
      targetId: uuid(s.targetId) ? s.targetId : null,
      distinctReporters: s.distinctReporters,
      slaDeadline: s.slaDeadline,
      overdue: s.overdue,
      createdAt: s.createdAt,
    },
    ...(count(d.policyVersion) ? { policyVersion: d.policyVersion } : {}),
    ...(typeof d.minimumRole === 'string' ? { minimumRole: d.minimumRole } : {}),
    reports,
    ...(subject ? { subject } : {}),
    assignedToYou: d.assignedToYou,
    priorDecisions: decisions,
  };
}
export async function readCaseDetail(caseId: string): Promise<Read<CheckedCaseDetail>> {
  if (!uuid(caseId)) return { status: 'not-found' };
  try {
    const data = checkedCaseDetail(
      await api<unknown>('/api/v1/moderation/cases/' + encodeURIComponent(caseId), {
        expectedStatus: 200,
        cache: 'no-store',
      }),
      caseId,
    );
    return data === null
      ? { status: 'error', message: 'The server returned an unconfirmed case. Try again.' }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.status === 404) return { status: 'not-found' };
      if (error.isForbidden) return { status: 'forbidden' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'The case is unavailable. Try again.' };
  }
}
