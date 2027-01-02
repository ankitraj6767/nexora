'use server';
import { api, ApiError } from '@/lib/api';
import { isUuid, ownAuthorId } from '../../../content/post-receipt';
import { checkedEvent, sameEvent, textPatch, type EventSnapshot, type EventText } from './receipt';

const READ = { method: 'GET', expectedStatus: 200, cache: 'no-store' } as const;
export type EditRead =
  | { status: 'ready'; event: EventSnapshot }
  | { status: 'denied' | 'unavailable' };
export type EditResult = { saved?: EventSnapshot; error?: string; check?: true };
async function actor() {
  return ownAuthorId(await api<unknown>('/api/v1/users/me', READ));
}
async function detail(id: string, owner: string) {
  return checkedEvent(await api<unknown>('/api/v1/events/' + id, READ), id, owner);
}
export async function readEditableEvent(id: string, expectedOwner?: string): Promise<EditRead> {
  if (!isUuid(id) || (expectedOwner !== undefined && !isUuid(expectedOwner)))
    return { status: 'unavailable' };
  try {
    const owner = await actor();
    if (!owner || (expectedOwner !== undefined && expectedOwner !== owner))
      return { status: 'unavailable' };
    const event = await detail(id, owner);
    if (!event || (await actor()) !== owner) return { status: 'unavailable' };
    return { status: 'ready', event };
  } catch (error) {
    return {
      status:
        error instanceof ApiError && [403, 404].includes(error.status) ? 'denied' : 'unavailable',
    };
  }
}
const review = {
  check: true,
  error:
    'The original event or save could not be confirmed. Review the current event before making another change. Do not resubmit this draft.',
} as const;
export async function updateEventText(base: EventSnapshot, draft: EventText): Promise<EditResult> {
  if (!base || !isUuid(base.id) || !isUuid(base.owner)) return review;
  const patch = textPatch(base, draft);
  if (!patch)
    return {
      error: 'Enter a valid title (1–160 characters) and description (up to 5000 characters).',
    };
  const fresh = await readEditableEvent(base.id, base.owner);
  if (fresh.status !== 'ready' || !sameEvent(base, fresh.event)) return review;
  if (Object.keys(patch).length === 0) return { error: 'No text changes to save.' };
  const expected = { ...fresh.event, ...patch };
  try {
    const receipt = checkedEvent(
      await api<unknown>('/api/v1/events/' + base.id, {
        method: 'PATCH',
        body: patch,
        expectedStatus: 200,
        noRetry: true,
      }),
      base.id,
      base.owner,
    );
    if (!receipt || !sameEvent(expected, receipt)) return review;
    const durable = await readEditableEvent(base.id, base.owner);
    return durable.status === 'ready' && sameEvent(expected, durable.event)
      ? { saved: durable.event }
      : review;
  } catch (error) {
    if (error instanceof ApiError && [400, 403, 404, 409, 422, 429].includes(error.status))
      return { error: error.readable, check: true };
    return review;
  }
}
