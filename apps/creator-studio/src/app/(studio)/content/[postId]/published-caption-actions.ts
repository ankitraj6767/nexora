'use server';
import { api, ApiError } from '@/lib/api';
import { isUuid } from '../post-receipt';
import { samePersistedTransitionTime } from '../persisted-transition-time';
import { CAPTION_READ, currentCaption } from './published-caption-read';
import {
  exactPublishedEdit,
  normalizedCaption,
  publishedCaption,
  samePublishedContext,
  samePublishedSnapshot,
  type PublishedCaption,
} from './published-caption-receipt';

type Result = { snapshot?: PublishedCaption; error?: string; check?: true };
const UNKNOWN: Result = {
  error:
    'The caption change could not be confirmed. Check the current caption before trying again.',
  check: true,
};
export async function readPublishedCaption(postId: string): Promise<Result> {
  try {
    const result = await currentCaption(postId);
    return result
      ? { snapshot: result.snapshot }
      : { error: 'This post is no longer confirmed as your published personal post.' };
  } catch {
    return { error: 'The current caption could not be read.' };
  }
}
export async function editPublishedCaption(
  previous: PublishedCaption,
  draft: string,
): Promise<Result> {
  if (
    !previous ||
    !isUuid(previous.postId) ||
    !isUuid(previous.authorId) ||
    !Array.isArray(previous.mediaIds)
  )
    return { error: 'Open the published post again first.' };
  let latest: Awaited<ReturnType<typeof currentCaption>>;
  try {
    latest = await currentCaption(previous.postId);
  } catch {
    return { error: 'We could not check the current post. No change was attempted.' };
  }
  if (!latest || !samePublishedSnapshot(latest.snapshot, previous))
    return {
      error:
        'This post changed since you opened it. No change was attempted. Check the current caption.',
      check: true,
    };
  const base = latest.snapshot;
  if (!base.editable)
    return { error: 'The edit window has closed. No change was attempted.', check: true };
  const body = normalizedCaption(draft, latest.limits.maxChars);
  if (!body) return { error: 'Enter a nonempty caption within the current character limit.' };
  if (body === base.body) return { snapshot: base };
  let receipt: PublishedCaption | null;
  const path = '/api/v1/posts/' + encodeURIComponent(base.postId);
  try {
    receipt = exactPublishedEdit(
      await api<unknown>(path, { method: 'PATCH', body: { body }, expectedStatus: 200 }),
      base,
      body,
      latest.limits,
    );
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![408, 409, 404, 410].includes(error.status)
    )
      return { error: error.readable };
    return UNKNOWN;
  }
  if (!receipt) return UNKNOWN;
  // A separate current read verifies that the requested caption is actually visible to its owner.
  // Never use a second mutation to resolve uncertainty.
  try {
    const readback = publishedCaption(
      await api<unknown>(path, CAPTION_READ),
      base.postId,
      base.authorId,
      latest.limits,
    );
    return readback &&
      samePublishedContext(receipt, readback) &&
      receipt.body === readback.body &&
      samePersistedTransitionTime(receipt.editedAt, readback.editedAt)
      ? { snapshot: readback }
      : UNKNOWN;
  } catch {
    return UNKNOWN;
  }
}
