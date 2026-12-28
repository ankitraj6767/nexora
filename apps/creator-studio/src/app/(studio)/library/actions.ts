'use server';

import { api, ApiError } from '@/lib/api';
import { formString, formStringRaw } from '@/lib/form';
import { isUuid, ownAuthorId } from '../content/post-receipt';

export interface AltTextState {
  error?: string;
  saved?: string;
  check?: true;
}
export interface DeleteMediaState {
  error?: string;
  done?: string;
  check?: true;
}
type MediaRead = { current?: string; unavailable?: true; error?: string };
const READ = { method: 'GET', expectedStatus: 200, cache: 'no-store' } as const;
const ownerUnavailable = {
  error:
    'The original library account could not be confirmed. Review your session before continuing.',
};
async function currentOwner(owner: string): Promise<boolean> {
  try {
    return ownAuthorId(await api<unknown>('/api/v1/users/me', READ)) === owner;
  } catch {
    return false;
  }
}
const statuses = ['PENDING', 'UPLOADED', 'PROCESSING', 'READY', 'FAILED', 'REJECTED'];
function exactMedia(raw: unknown, id: string, visual = false): string | null {
  if (!raw || typeof raw !== 'object') return null;
  const media = raw as Record<string, unknown>;
  if (
    media.id !== id ||
    typeof media.status !== 'string' ||
    !statuses.includes(media.status) ||
    typeof media.kind !== 'string' ||
    (visual && !['IMAGE', 'GIF', 'VIDEO'].includes(media.kind)) ||
    (media.altText != null && typeof media.altText !== 'string')
  )
    return null;
  return typeof media.altText === 'string' ? media.altText : '';
}
function definite(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![404, 408, 409].includes(error.status)
  );
}

/** The exact authenticated asset and description must be returned; never revalidate a Flight receipt. */
export async function saveAltText(
  owner: string,
  _previous: AltTextState,
  formData: FormData,
): Promise<AltTextState> {
  const assetId = formString(formData, 'assetId');
  const altText = formStringRaw(formData, 'altText').trim();
  if (!isUuid(assetId)) return { error: 'Nothing to describe.' };
  if (altText.length > 1000) return { error: 'Descriptions can be up to 1,000 characters.' };
  if (!isUuid(owner) || !(await currentOwner(owner))) return ownerUnavailable;
  try {
    const raw = await api<unknown>(`/api/v1/media/${assetId}/alt-text`, {
      method: 'PATCH',
      body: { altText },
      expectedStatus: 200,
    });
    const actual = exactMedia(raw, assetId, true);
    if (actual === altText) return { saved: actual };
  } catch (error) {
    if (definite(error)) return { error: error.readable };
  }
  return {
    error:
      'The description change could not be confirmed. Check the current description before retrying.',
    check: true,
  };
}

/** Only the explicit successful 204 confirms deletion. A 404 or transport error cannot prove it. */
export async function deleteMedia(
  owner: string,
  _previous: DeleteMediaState,
  formData: FormData,
): Promise<DeleteMediaState> {
  const assetId = formString(formData, 'assetId');
  if (!isUuid(assetId)) return { error: 'Nothing to delete.' };
  if (!isUuid(owner) || !(await currentOwner(owner))) return ownerUnavailable;
  try {
    await api<void>(`/api/v1/media/${assetId}`, { method: 'DELETE', expectedStatus: 204 });
    return { done: 'Deleted' };
  } catch (error) {
    if (definite(error)) return { error: error.readable };
    return {
      error: 'Deletion could not be confirmed. Check the file before trying again.',
      check: true,
    };
  }
}

export async function readMediaMutation(owner: string, assetId: string): Promise<MediaRead> {
  if (!isUuid(assetId)) return { error: 'That file could not be identified.' };
  if (!isUuid(owner) || !(await currentOwner(owner))) return ownerUnavailable;
  try {
    const raw = await api<unknown>(`/api/v1/media/${assetId}`, {
      method: 'GET',
      expectedStatus: 200,
      cache: 'no-store',
    });
    const current = exactMedia(raw, assetId);
    return current !== null ? { current } : { error: 'The current file could not be verified.' };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return { unavailable: true };
    return { error: 'The current file could not be verified. Check again before retrying.' };
  }
}
