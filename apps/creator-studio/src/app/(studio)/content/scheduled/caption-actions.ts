'use server';
import { api, ApiError } from '@/lib/api';
import { isUuid, ownAuthorId } from '../post-receipt';
import {
  captionBody,
  captionSnapshot,
  exactCaptionReceipt,
  sameCaptionContext,
  type CaptionSnapshot,
} from './caption-receipt';

type Result = { snapshot?: CaptionSnapshot; error?: string; check?: true };
const READ = { method: 'GET', cache: 'no-store', expectedStatus: 200 } as const;
async function readOwned(ownerId: string, postId: string): Promise<CaptionSnapshot | null> {
  if (!isUuid(ownerId) || !isUuid(postId)) return null;
  const authorId = ownAuthorId(await api<unknown>('/api/v1/users/me', READ));
  if (authorId !== ownerId) return null;
  return captionSnapshot(await api<unknown>(`/api/v1/posts/${postId}`, READ), postId, authorId);
}
export async function readScheduledCaption(ownerId: string, postId: string): Promise<Result> {
  try {
    const snapshot = await readOwned(ownerId, postId);
    return snapshot
      ? { snapshot }
      : {
          error:
            'This post is no longer confirmed as your scheduled post. Check the scheduled list.',
        };
  } catch {
    return { error: 'The current scheduled caption could not be read.' };
  }
}
const UNKNOWN: Result = {
  error:
    'The caption change could not be confirmed. Check the current caption before trying again.',
  check: true,
};
export async function editScheduledCaption(
  previous: CaptionSnapshot,
  draft: string,
): Promise<Result> {
  const body = captionBody(draft);
  if (!body) return { error: 'Enter a nonempty caption of up to 5,000 characters.' };
  if (
    !previous ||
    !isUuid(previous.authorId) ||
    !isUuid(previous.postId) ||
    !Array.isArray(previous.mediaIds)
  )
    return { error: 'Open the scheduled post again first.' };
  let latest: CaptionSnapshot | null;
  try {
    latest = await readOwned(previous.authorId, previous.postId);
  } catch {
    return { error: 'We could not check the current post. No change was attempted.' };
  }
  if (!latest || !sameCaptionContext(latest, previous) || latest.body !== previous.body) {
    return {
      error:
        'This post changed since you opened it. No change was attempted. Check the current caption.',
      check: true,
    };
  }
  if (body === latest.body) return { snapshot: latest };
  try {
    const raw = await api<unknown>(`/api/v1/posts/${latest.postId}/scheduled-caption`, {
      method: 'PATCH',
      body: { body, expectedBody: latest.body, expectedScheduledFor: latest.scheduledFor },
      expectedStatus: 200,
    });
    const snapshot = exactCaptionReceipt(raw, latest, body);
    return snapshot ? { snapshot } : UNKNOWN;
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![408, 409, 404].includes(error.status)
    )
      return { error: error.readable };
    return UNKNOWN;
  }
}
