import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import type { DeadLetterDetail } from '@/lib/types';
import { isUuid } from '@/lib/validate';
import { checkedDeadLetterList } from '../dead-letter-list-read';

const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
const attemptCount = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 32767;
export function checkedSelectedDeadLetter(raw: unknown, entryId: string): DeadLetterDetail | null {
  if (!isUuid(entryId)) return null;
  const detail = object(raw);
  if (!detail) return null;
  const entry = checkedDeadLetterList(
    { items: [detail.entry], totalCount: null, nextCursor: null },
    { status: 'ALL' },
  )?.items[0];
  if (
    entry?.id.toLowerCase() !== entryId.toLowerCase() ||
    typeof detail.outboxRowExists !== 'boolean' ||
    typeof detail.outboxPublished !== 'boolean' ||
    typeof detail.replayable !== 'boolean' ||
    detail.replayable !==
      (entry.resolvedAt == null && detail.outboxRowExists && !detail.outboxPublished) ||
    (detail.outboxRowExists
      ? !attemptCount(detail.outboxAttempts)
      : detail.outboxAttempts != null || detail.outboxPublished)
  )
    return null;
  // Preserve the one already-authorized native payload precisely as returned. No other fields or
  // additional evidence are projected; mutation control receives only the explicit metadata below.
  return {
    entry,
    payload: detail.payload,
    outboxRowExists: detail.outboxRowExists,
    outboxPublished: detail.outboxPublished,
    replayable: detail.replayable,
    ...(attemptCount(detail.outboxAttempts) ? { outboxAttempts: detail.outboxAttempts } : {}),
  };
}
export async function readSelectedDeadLetter(entryId: string): Promise<Read<DeadLetterDetail>> {
  if (!isUuid(entryId)) return { status: 'error', message: 'Invalid selected dead letter.' };
  try {
    const data = checkedSelectedDeadLetter(
      await api<unknown>('/api/v1/admin/dead-letters/' + encodeURIComponent(entryId), {
        expectedStatus: 200,
        cache: 'no-store',
      }),
      entryId,
    );
    return data === null
      ? {
          status: 'error',
          message: 'The server returned an unconfirmed dead-letter detail. Try again.',
        }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      if (error.status === 404) return { status: 'not-found' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'The dead letter is unavailable. Try again.' };
  }
}
