'use server';
import { api, ApiError } from '@/lib/api';
import { isUuid, ownAuthorId } from '../../content/post-receipt';
import { createBody, createdEvent, type EventDraft, type CreatedEvent } from '../event-receipt';
export interface EventCreationResult {
  saved?: CreatedEvent;
  error?: string;
  fieldErrors?: Record<string, string>;
  check?: true;
}
const READ = { method: 'GET', expectedStatus: 200, cache: 'no-store' } as const;
async function current(owner: string): Promise<boolean> {
  return isUuid(owner) && ownAuthorId(await api<unknown>('/api/v1/users/me', READ)) === owner;
}
const unknown: EventCreationResult = {
  check: true,
  error:
    'Event creation could not be confirmed. Review your current events before starting another. Do not submit this draft again.',
};
export async function createPersonalEvent(
  owner: string,
  draft: EventDraft,
): Promise<EventCreationResult> {
  const body = createBody(draft);
  if (!isUuid(owner) || !body)
    return {
      error: 'Check the title, visibility, date, end time and field limits. No event was created.',
    };
  try {
    if (!(await current(owner)))
      return {
        check: true,
        error: 'The original account could not be confirmed. No creation was attempted.',
      };
  } catch {
    return {
      check: true,
      error: 'The original account could not be confirmed. No creation was attempted.',
    };
  }
  try {
    const saved = createdEvent(
      await api<unknown>('/api/v1/events', {
        method: 'POST',
        body,
        expectedStatus: 201,
        noRetry: true,
      }),
      owner,
      body,
    );
    return saved ? { saved } : unknown;
  } catch (error) {
    if (error instanceof ApiError && [400, 403, 409, 422, 429].includes(error.status))
      return {
        error: error.readable,
        fieldErrors: Object.fromEntries(error.fieldErrors.map((d) => [d.field, d.message])),
      };
    return unknown;
  }
}
export async function checkEventOwner(owner: string): Promise<boolean> {
  try {
    return await current(owner);
  } catch {
    return false;
  }
}
