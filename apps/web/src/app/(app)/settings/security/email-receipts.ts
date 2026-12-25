import type { ActionResult } from '../../actions';

export const emailUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function validEmailInput(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value === value.trim() &&
    value.length <= 320 &&
    /^[^\s@]+@[^\s@]+$/.test(value)
  );
}

function positiveDuration(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const parts = /^PT(?:(\d{1,2})H)?(?:(\d{1,2})M)?(?:(\d{1,2}(?:\.\d{1,9})?)S)?$/.exec(value);
  if (!parts) return false;
  const seconds = Number(parts[1] ?? 0) * 3600 + Number(parts[2] ?? 0) * 60 + Number(parts[3] ?? 0);
  return seconds > 0 && seconds <= 86400;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function readEmailRequest(value: unknown): { changeId: string; notice: string } | null {
  const row = record(value);
  return typeof row?.changeId === 'string' &&
    emailUuid.test(row.changeId) &&
    positiveDuration(row.validFor) &&
    typeof row.notice === 'string' &&
    row.notice.trim() !== '' &&
    row.notice.length <= 500
    ? { changeId: row.changeId, notice: row.notice }
    : null;
}

export function readEmailCompletion(value: unknown): { otherSessionsEnded: number } | null {
  const count = record(value)?.otherSessionsEnded;
  return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0
    ? { otherSessionsEnded: count }
    : null;
}

export function matchesEmailOwner(value: unknown, userId: string): boolean {
  const row = record(value);
  return row?.isSelf === true && row.userId === userId;
}

/**
 * Coalesce duplicate invocations of one guarded action. Only an explicit, pre-execution step-up
 * refusal permits one more dispatch. An uncertain or completed action never replays.
 */
export function singleEmailAttempt<R extends ActionResult>(
  action: () => Promise<R>,
  current: () => boolean,
  stale: R,
): () => Promise<R> {
  let attempt: Promise<R> | null = null;
  let dispatched = 0;
  return () => {
    if (!current()) return Promise.resolve(stale);
    if (!attempt) {
      dispatched++;
      attempt = Promise.resolve()
        .then(() => (current() ? action() : stale))
        .then((result) => {
          if (dispatched === 1 && result.ok === false && result.code === 'STEP_UP_REQUIRED')
            attempt = null;
          return result;
        });
    }
    return attempt;
  };
}
