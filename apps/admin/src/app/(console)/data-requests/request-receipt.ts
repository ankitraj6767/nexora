import type { DataRequest } from '@/lib/types';
import { isUuid } from '@/lib/validate';

export type RequestVerb = 'cancel' | 'expedite' | 'rerun';

const TYPES = ['EXPORT', 'DELETION', 'CORRECTION', 'RESTRICTION', 'OBJECTION'];
const STATUSES = [
  'RECEIVED',
  'VERIFIED',
  'IN_PROGRESS',
  'COMPLETED',
  'PARTIALLY_FULFILLED',
  'REJECTED',
  'CANCELLED',
];
const INSTANTS = ['graceEndsAt', 'startedAt', 'completedAt', 'exportExpiresAt'] as const;
const FLAGS = ['exportAvailable', 'canCancel', 'canExpedite', 'canRerun'] as const;
function instant(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

export function requestView(raw: unknown): DataRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as DataRequest;
  if (
    !isUuid(value.id) ||
    !isUuid(value.userId) ||
    !TYPES.includes(value.type) ||
    !STATUSES.includes(value.status) ||
    !instant(value.createdAt) ||
    INSTANTS.some((key) => value[key] != null && !instant(value[key])) ||
    FLAGS.some((key) => typeof value[key] !== 'boolean') ||
    (value.failureReason != null && typeof value.failureReason !== 'string')
  )
    return null;
  return value;
}

export function eligible(request: DataRequest, verb: RequestVerb): boolean {
  switch (verb) {
    case 'cancel':
      return (
        request.type === 'EXPORT' &&
        request.canCancel &&
        ['RECEIVED', 'VERIFIED'].includes(request.status) &&
        request.startedAt == null &&
        !request.exportAvailable
      );
    case 'expedite':
      return (
        request.type === 'DELETION' &&
        request.status === 'VERIFIED' &&
        request.canExpedite &&
        instant(request.graceEndsAt) &&
        request.startedAt == null
      );
    case 'rerun':
      return (
        request.canRerun &&
        (request.status === 'REJECTED' ||
          (request.status === 'IN_PROGRESS' && instant(request.startedAt)))
      );
  }
}

function sameTarget(a: DataRequest, b: DataRequest): boolean {
  return a.id === b.id && a.userId === b.userId && a.type === b.type && a.createdAt === b.createdAt;
}
export function exactPreflight(
  raw: unknown,
  displayed: DataRequest,
  verb: RequestVerb,
): DataRequest | null {
  const fresh = requestView(raw);
  return fresh &&
    sameTarget(fresh, displayed) &&
    fresh.status === displayed.status &&
    INSTANTS.every((key) => (fresh[key] ?? null) === (displayed[key] ?? null)) &&
    FLAGS.every((key) => fresh[key] === displayed[key]) &&
    (fresh.failureReason ?? null) === (displayed.failureReason ?? null) &&
    eligible(fresh, verb)
    ? fresh
    : null;
}

export function exactReceipt(
  raw: unknown,
  before: DataRequest,
  verb: RequestVerb,
): DataRequest | null {
  const after = requestView(raw);
  if (
    !after ||
    !sameTarget(after, before) ||
    (after.completedAt ?? null) !== (before.completedAt ?? null) ||
    (after.exportExpiresAt ?? null) !== (before.exportExpiresAt ?? null)
  )
    return null;
  if (verb === 'cancel') {
    return after.status === 'CANCELLED' &&
      !after.canCancel &&
      !after.canExpedite &&
      !after.canRerun &&
      after.startedAt == null &&
      !after.exportAvailable &&
      (after.graceEndsAt ?? null) === (before.graceEndsAt ?? null)
      ? after
      : null;
  }
  if (verb === 'expedite') {
    return after.status === 'VERIFIED' &&
      after.canExpedite === false &&
      after.startedAt == null &&
      instant(after.graceEndsAt) &&
      instant(before.graceEndsAt) &&
      Date.parse(after.graceEndsAt) < Date.parse(before.graceEndsAt) &&
      !after.canCancel &&
      !after.canRerun
      ? after
      : null;
  }
  // A deletion's original start survives rerun so a partially erased account cannot be
  // reactivated. Only nondestructive requests clear their start time.
  const expectedStart = before.type === 'DELETION' ? (before.startedAt ?? null) : null;
  return after.status === 'VERIFIED' &&
    (after.startedAt ?? null) === expectedStart &&
    (before.type !== 'DELETION' || !after.canCancel) &&
    after.failureReason == null &&
    !after.canRerun &&
    (after.graceEndsAt ?? null) === (before.graceEndsAt ?? null)
    ? after
    : null;
}
