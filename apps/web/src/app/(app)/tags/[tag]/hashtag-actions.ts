'use server';
import { api } from '@/lib/api';
import { normaliseTag } from '@/lib/hashtags';
import {
  currentTagViewer,
  exactTagFollow,
  exactTagSummary,
  tagReadScope,
  tagViewer,
} from '@/lib/tag-page';

export type HashtagFollowResult =
  | { ok: true; tag: string; following: boolean }
  | { ok: false; code: 'TAG_SCOPE_CHANGED' | 'TAG_FOLLOW_UNCONFIRMED' };

/** Exact desired current-account follow state. A public tag page must still prove its current tag.
 * The separate own-follow tray may later remove a known blocked own row; do not derive it from a denied header. */
export async function setHashtagFollow(
  tag: string,
  follow: boolean,
  viewerId: string,
): Promise<HashtagFollowResult> {
  if (
    typeof tag !== 'string' ||
    normaliseTag(tag) !== tag ||
    typeof follow !== 'boolean' ||
    !tagViewer(viewerId) ||
    !(await currentTagViewer(viewerId))
  )
    return { ok: false, code: 'TAG_SCOPE_CHANGED' };
  const encoded = encodeURIComponent(tag);
  try {
    const current = exactTagSummary(
      await api<unknown>(`/api/v1/hashtags/${encoded}`, tagReadScope),
      tag,
    );
    if (!current) return { ok: false, code: 'TAG_SCOPE_CHANGED' };
  } catch {
    return { ok: false, code: 'TAG_SCOPE_CHANGED' };
  }
  try {
    const state = await api<unknown>(`/api/v1/hashtags/${encoded}/follow`, {
      ...tagReadScope,
      method: follow ? 'PUT' : 'DELETE',
    });
    if (!exactTagFollow(state, tag, follow) || !(await currentTagViewer(viewerId)))
      return { ok: false, code: 'TAG_FOLLOW_UNCONFIRMED' };
    return { ok: true, tag, following: follow };
  } catch {
    return { ok: false, code: 'TAG_FOLLOW_UNCONFIRMED' };
  }
}
