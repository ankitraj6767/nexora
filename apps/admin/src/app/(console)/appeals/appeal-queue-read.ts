import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import type { QueuedAppeal } from '@/lib/types';
import { isUuid } from '@/lib/validate';
import { HISTORY_ACTIONS } from '../moderation-history/decision-history-read';
import { appealReviewContext } from './review-context';

export const APPEAL_QUEUE_LIMIT = 50;
const actions = new Set<string>(HISTORY_ACTIONS);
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
export function checkedAppealQueue(raw: unknown): QueuedAppeal[] | null {
  if (!Array.isArray(raw) || raw.length > APPEAL_QUEUE_LIMIT) return null;
  const out: QueuedAppeal[] = [],
    appeals = new Set<string>(),
    decisions = new Set<string>();
  let prior: string | null = null;
  for (const value of raw as unknown[]) {
    const r = object(value),
      created = instant(r?.createdAt),
      due = instant(r?.slaDeadline);
    if (
      !r ||
      !uuid(r.appealId) ||
      appeals.has(r.appealId.toLowerCase()) ||
      !uuid(r.decisionId) ||
      decisions.has(r.decisionId.toLowerCase()) ||
      (r.status !== 'RECEIVED' && r.status !== 'IN_REVIEW') ||
      !created ||
      !due ||
      due <= created ||
      typeof r.createdAt !== 'string' ||
      typeof r.slaDeadline !== 'string' ||
      typeof r.overdue !== 'boolean' ||
      (r.statement != null &&
        (typeof r.statement !== 'string' || [...r.statement].length > 2000)) ||
      (r.structuredReason != null &&
        (typeof r.structuredReason !== 'string' || [...r.structuredReason].length > 48)) ||
      (r.canAssign != null && typeof r.canAssign !== 'boolean') ||
      (r.canDecide != null && typeof r.canDecide !== 'boolean') ||
      (r.canAssign === true && r.status !== 'RECEIVED')
    )
      return null;
    // Native queue orders SLA deadline, then filed time; exact same-time ties have no UUID ordering.
    const key = due + created;
    if (prior !== null && key < prior) return null;
    prior = key;
    appeals.add(r.appealId.toLowerCase());
    decisions.add(r.decisionId.toLowerCase());
    const safe: QueuedAppeal = {
      appealId: r.appealId,
      decisionId: r.decisionId,
      status: r.status,
      createdAt: r.createdAt,
      slaDeadline: r.slaDeadline,
      overdue: r.overdue,
      ...(typeof r.statement === 'string' ? { statement: r.statement } : {}),
      ...(typeof r.structuredReason === 'string' ? { structuredReason: r.structuredReason } : {}),
      canAssign: r.canAssign === true,
      canDecide: false,
    };
    // Only the current native permission flag plus complete context permits a review.
    // Preserve routing-only rows on older/incomplete responses without exposing any raw context.
    if (r.canDecide === true) {
      const c = object(r.originalDecision);
      if (
        c &&
        uuid(c.caseId) &&
        typeof c.action === 'string' &&
        actions.has(c.action) &&
        typeof c.policyRule === 'string' &&
        c.policyRule.trim() !== '' &&
        [...c.policyRule].length <= 120 &&
        (c.durationSeconds == null ||
          (typeof c.durationSeconds === 'number' &&
            Number.isSafeInteger(c.durationSeconds) &&
            c.durationSeconds > 0 &&
            c.durationSeconds <= 2147483647))
      ) {
        const context = {
          caseId: c.caseId,
          action: c.action,
          policyRule: c.policyRule,
          ...(typeof c.durationSeconds === 'number' ? { durationSeconds: c.durationSeconds } : {}),
        };
        if (appealReviewContext({ ...safe, canDecide: true, originalDecision: context })) {
          safe.canDecide = true;
          safe.originalDecision = context;
        }
      }
    }
    out.push(safe);
  }
  return out;
}
export async function readAppealQueue(): Promise<Read<QueuedAppeal[]>> {
  try {
    const data = checkedAppealQueue(
      await api<unknown>('/api/v1/moderation/appeals?limit=' + String(APPEAL_QUEUE_LIMIT), {
        expectedStatus: 200,
        cache: 'no-store',
      }),
    );
    return data === null
      ? { status: 'error', message: 'The server returned an unconfirmed appeal queue. Try again.' }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'The appeal queue is unavailable. Try again.' };
  }
}
