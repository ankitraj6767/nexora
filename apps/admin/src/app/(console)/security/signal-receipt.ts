import type { SecuritySignal, SignalStatus } from '@/lib/types';
import { isUuid } from '@/lib/validate';

export type SignalTarget = Omit<SecuritySignal, 'detail'>;
export type TriageOutcome = 'acknowledge' | 'dismiss';
const STATUSES: readonly SignalStatus[] = ['OPEN', 'ACKNOWLEDGED', 'DISMISSED'];
function instant(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}
export function targetView(raw: unknown): SignalTarget | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as SignalTarget;
  if (
    !isUuid(s.id) ||
    typeof s.type !== 'string' ||
    !s.type ||
    !['USER', 'KEY'].includes(s.subjectType) ||
    (s.subjectUserId != null && !isUuid(s.subjectUserId)) ||
    (s.subjectType === 'KEY' && s.subjectUserId != null) ||
    typeof s.detector !== 'string' ||
    !s.detector ||
    typeof s.score !== 'number' ||
    !Number.isFinite(s.score) ||
    s.score < 0 ||
    s.score > 1 ||
    !Number.isSafeInteger(s.occurrences) ||
    s.occurrences < 1 ||
    !STATUSES.includes(s.status) ||
    !instant(s.firstSeenAt) ||
    !instant(s.lastSeenAt) ||
    Date.parse(s.lastSeenAt) < Date.parse(s.firstSeenAt) ||
    (s.triagedBy != null && !isUuid(s.triagedBy)) ||
    (s.triagedAt != null && !instant(s.triagedAt)) ||
    (s.triageNote != null && typeof s.triageNote !== 'string')
  )
    return null;
  // The indicator's detail is not needed in a mutation result or confirmation target.
  return {
    id: s.id,
    type: s.type,
    subjectType: s.subjectType,
    subjectUserId: s.subjectUserId,
    score: s.score,
    detector: s.detector,
    occurrences: s.occurrences,
    status: s.status,
    triagedBy: s.triagedBy,
    triagedAt: s.triagedAt,
    triageNote: s.triageNote,
    firstSeenAt: s.firstSeenAt,
    lastSeenAt: s.lastSeenAt,
  };
}
export function statusFor(outcome: TriageOutcome): SignalStatus {
  return outcome === 'acknowledge' ? 'ACKNOWLEDGED' : 'DISMISSED';
}
function sameObservation(a: SignalTarget, b: SignalTarget): boolean {
  return (
    a.id === b.id &&
    a.type === b.type &&
    a.subjectType === b.subjectType &&
    (a.subjectUserId ?? null) === (b.subjectUserId ?? null) &&
    a.detector === b.detector &&
    a.firstSeenAt === b.firstSeenAt &&
    a.lastSeenAt === b.lastSeenAt &&
    a.score === b.score &&
    a.occurrences === b.occurrences
  );
}
export function exactPreflight(
  raw: unknown,
  displayed: SignalTarget,
  outcome: TriageOutcome,
): SignalTarget | null {
  const fresh = targetView(raw);
  return fresh &&
    sameObservation(fresh, displayed) &&
    fresh.status === displayed.status &&
    fresh.status !== statusFor(outcome) &&
    (fresh.triagedAt ?? null) === (displayed.triagedAt ?? null) &&
    (fresh.triagedBy ?? null) === (displayed.triagedBy ?? null) &&
    (fresh.triageNote ?? null) === (displayed.triageNote ?? null)
    ? fresh
    : null;
}
export function exactTriage(
  raw: unknown,
  displayed: SignalTarget,
  outcome: TriageOutcome,
  actor: string,
  note: string,
): SignalTarget | null {
  const result = targetView(raw);
  return result &&
    sameObservation(result, displayed) &&
    result.status === statusFor(outcome) &&
    result.triagedBy === actor &&
    instant(result.triagedAt) &&
    Date.parse(result.triagedAt) >= Date.parse(displayed.firstSeenAt) &&
    result.triageNote === note
    ? result
    : null;
}
