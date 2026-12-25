import type { DeadLetterDetail, DeadLetterEntry } from '@/lib/types';
import { isUuid } from '@/lib/validate';

export type DeadLetterTarget = Omit<DeadLetterDetail, 'payload'>;
export type ResolutionVerb = 'replay' | 'discard';
function instant(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}
function entryView(raw: unknown): DeadLetterEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const entry = raw as DeadLetterEntry;
  if (
    !isUuid(entry.id) ||
    !isUuid(entry.originalEventId) ||
    !isUuid(entry.aggregateId) ||
    typeof entry.eventType !== 'string' ||
    !entry.eventType ||
    typeof entry.aggregateType !== 'string' ||
    !entry.aggregateType ||
    (entry.consumerName != null && typeof entry.consumerName !== 'string') ||
    (entry.error != null && typeof entry.error !== 'string') ||
    (entry.resolutionNote != null && typeof entry.resolutionNote !== 'string') ||
    !Number.isInteger(entry.attempts) ||
    entry.attempts < 0 ||
    !instant(entry.createdAt)
  )
    return null;
  return entry;
}
function validUnresolved(entry: DeadLetterEntry): boolean {
  return entry.resolvedAt == null && entry.resolvedBy == null;
}
export function targetView(raw: unknown): DeadLetterTarget | null {
  if (!raw || typeof raw !== 'object') return null;
  const detail = raw as DeadLetterTarget;
  const entry = entryView(detail.entry);
  if (
    !entry ||
    !validUnresolved(entry) ||
    typeof detail.outboxRowExists !== 'boolean' ||
    typeof detail.outboxPublished !== 'boolean' ||
    typeof detail.replayable !== 'boolean' ||
    detail.replayable !== (detail.outboxRowExists && !detail.outboxPublished) ||
    (detail.outboxRowExists
      ? !Number.isInteger(detail.outboxAttempts) || (detail.outboxAttempts ?? -1) < 0
      : detail.outboxAttempts != null || detail.outboxPublished)
  )
    return null;
  // Never return the detail payload from a mutation action.
  return {
    entry,
    outboxRowExists: detail.outboxRowExists,
    outboxPublished: detail.outboxPublished,
    outboxAttempts: detail.outboxAttempts,
    replayable: detail.replayable,
  };
}
function sameEntry(a: DeadLetterEntry, b: DeadLetterEntry): boolean {
  return (
    a.id === b.id &&
    a.originalEventId === b.originalEventId &&
    a.eventType === b.eventType &&
    a.aggregateType === b.aggregateType &&
    a.aggregateId === b.aggregateId &&
    (a.consumerName ?? null) === (b.consumerName ?? null) &&
    (a.error ?? null) === (b.error ?? null) &&
    a.attempts === b.attempts &&
    a.createdAt === b.createdAt
  );
}
export function exactPending(
  raw: unknown,
  displayed: DeadLetterTarget,
  verb: ResolutionVerb,
): DeadLetterTarget | null {
  const fresh = targetView(raw);
  return fresh &&
    sameEntry(fresh.entry, displayed.entry) &&
    (fresh.entry.resolutionNote ?? null) === (displayed.entry.resolutionNote ?? null) &&
    fresh.outboxRowExists === displayed.outboxRowExists &&
    fresh.outboxPublished === displayed.outboxPublished &&
    (fresh.outboxAttempts ?? null) === (displayed.outboxAttempts ?? null) &&
    fresh.replayable === displayed.replayable &&
    (verb !== 'replay' || fresh.replayable)
    ? fresh
    : null;
}
export function exactResolution(
  raw: unknown,
  displayed: DeadLetterTarget,
  verb: ResolutionVerb,
  actor: string,
  note: string,
): DeadLetterEntry | null {
  const entry = entryView(raw);
  const expectedNote = `${verb === 'replay' ? 'REPLAYED' : 'DISCARDED'}: ${note}`;
  return entry &&
    sameEntry(entry, displayed.entry) &&
    entry.resolvedBy === actor &&
    instant(entry.resolvedAt) &&
    Date.parse(entry.resolvedAt) >= Date.parse(displayed.entry.createdAt) &&
    entry.resolutionNote === expectedNote
    ? entry
    : null;
}
