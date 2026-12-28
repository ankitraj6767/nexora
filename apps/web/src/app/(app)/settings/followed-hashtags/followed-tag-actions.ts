'use server';
import { api } from '@/lib/api';
import { currentFollowedTag, type FollowedTagSelection } from '@/lib/followed-hashtags';
import { currentTagViewer, exactTagFollow, exactTagSummary, tagReadScope } from '@/lib/tag-page';

/** An own historical row may outlive the tag's public visibility. Never infer a usable public link. */
export async function openFollowedTag(
  selection: FollowedTagSelection,
): Promise<{ kind: 'open'; tag: string } | { kind: 'unavailable' }> {
  if (!(await currentFollowedTag(selection))) return { kind: 'unavailable' };
  try {
    const summary = exactTagSummary(
      await api<unknown>(`/api/v1/hashtags/${encodeURIComponent(selection.tag)}`, tagReadScope),
      selection.tag,
    );
    return summary?.following === true && (await currentTagViewer(selection.viewerId))
      ? { kind: 'open', tag: selection.tag }
      : { kind: 'unavailable' };
  } catch {
    return { kind: 'unavailable' };
  }
}
/** Native own DELETE is allowed for an exact own blocked follow, independently of public summary access. */
export async function unfollowOwnTag(
  selection: FollowedTagSelection,
): Promise<{ kind: 'confirmed'; tag: string } | { kind: 'review' }> {
  if (!(await currentFollowedTag(selection))) return { kind: 'review' };
  try {
    const receipt = await api<unknown>(
      `/api/v1/hashtags/${encodeURIComponent(selection.tag)}/follow`,
      { ...tagReadScope, method: 'DELETE' },
    );
    return exactTagFollow(receipt, selection.tag, false) &&
      (await currentTagViewer(selection.viewerId))
      ? { kind: 'confirmed', tag: selection.tag }
      : { kind: 'review' };
  } catch {
    return { kind: 'review' };
  }
}
