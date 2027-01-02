'use server';
import { api, ApiError } from '@/lib/api';
import { isUuid, ownAuthorId } from '../../post-receipt';
import {
  storyBody,
  checkedStory,
  sameCreatedStory,
  type StoryDraft,
  type StoryReceipt,
} from './receipt';
export type StoryResult = { saved?: StoryReceipt; error?: string; check?: true };
const READ = { method: 'GET', expectedStatus: 200, cache: 'no-store' } as const;
async function current(owner: string) {
  return isUuid(owner) && ownAuthorId(await api<unknown>('/api/v1/users/me', READ)) === owner;
}
const unknown: StoryResult = {
  check: true,
  error:
    'Story publication could not be confirmed. Review your current history before starting another. Do not submit this draft again.',
};
export async function publishTextStory(owner: string, draft: StoryDraft): Promise<StoryResult> {
  const body = storyBody(draft);
  if (!isUuid(owner) || !body)
    return { error: 'Enter 1–500 characters and choose an audience. No story was published.' };
  try {
    if (!(await current(owner)))
      return {
        check: true,
        error: 'The original account could not be confirmed. No publication was attempted.',
      };
  } catch {
    return {
      check: true,
      error: 'The original account could not be confirmed. No publication was attempted.',
    };
  }
  let mutation: StoryReceipt | null;
  try {
    mutation = checkedStory(
      await api<unknown>('/api/v1/stories', {
        method: 'POST',
        body,
        expectedStatus: 201,
        noRetry: true,
      }),
      owner,
      body,
      true,
    );
  } catch (error) {
    if (error instanceof ApiError && [400, 403, 409, 422, 429].includes(error.status))
      return { error: error.readable };
    return unknown;
  }
  try {
    if (!mutation || !(await current(owner))) return unknown;
    const durable = checkedStory(
      await api<unknown>('/api/v1/stories/' + mutation.id, READ),
      owner,
      body,
      false,
    );
    if (!durable || !sameCreatedStory(mutation, durable) || !(await current(owner))) return unknown;
    return { saved: durable };
  } catch {
    // Independent read rejection never reopens a possibly committed draft.
    return unknown;
  }
}
export async function checkStoryOwner(owner: string): Promise<boolean> {
  try {
    return await current(owner);
  } catch {
    return false;
  }
}
