'use server';
import { api, ApiError } from '@/lib/api';
import type { CommunityView, ProfileView, CommunityAnnouncementView } from '@/lib/types';
import {
  exactModerationAuthority,
  validModerationScope,
  type ModerationScope,
} from '@/lib/community-moderation-receipt';
import {
  announcementBody,
  announcementSelection,
  exactAnnouncementCreation,
  exactAnnouncementList,
  sameAnnouncementSelection,
  validAnnouncementSelection,
  type AnnouncementSelection,
} from '@/lib/community-announcement-receipt';
import type { ActionResult } from '../actions';
type Result = ActionResult & { unconfirmed?: boolean };
const unknown = { ok: false, unconfirmed: true } as const;
const read = { expectedStatus: 200, rejectRedirect: true } as const;
async function currentAnnouncements(
  scope: ModerationScope,
): Promise<CommunityAnnouncementView[] | null> {
  if (!validModerationScope(scope)) return null;
  try {
    const viewer = await api<ProfileView>('/api/v1/users/me', read);
    if (viewer?.userId !== scope.viewerId) return null;
    const current = await api<CommunityView>(`/api/v1/communities/${scope.communityId}`, read);
    if (!exactModerationAuthority(scope, current)) return null;
    return exactAnnouncementList(
      await api<unknown>(`/api/v1/communities/${scope.communityId}/announcements?limit=20`, read),
      scope.communityId,
    );
  } catch {
    return null;
  }
}
function failure(error: unknown): Result {
  return error instanceof ApiError && [400, 422].includes(error.status)
    ? { ok: false, error: error.message }
    : unknown;
}
export async function postAnnouncement(scope: ModerationScope, input: string): Promise<Result> {
  const body = announcementBody(input);
  if (!body) return { ok: false, error: 'Write a valid announcement first.' };
  const current = await currentAnnouncements(scope);
  if (!current) return unknown;
  try {
    const receipt = await api<unknown>(`/api/v1/communities/${scope.communityId}/announcements`, {
      method: 'POST',
      body: { body },
      expectedStatus: 201,
      rejectRedirect: true,
      noRetry: true,
    });
    return exactAnnouncementCreation(receipt, scope.communityId, scope.viewerId, body, current)
      ? { ok: true }
      : unknown;
  } catch (error) {
    return failure(error);
  }
}
export async function removeAnnouncement(
  scope: ModerationScope,
  selected: AnnouncementSelection,
): Promise<Result> {
  if (!validAnnouncementSelection(selected)) return unknown;
  const current = await currentAnnouncements(scope);
  if (!current?.some((row) => sameAnnouncementSelection(announcementSelection(row), selected)))
    return unknown;
  try {
    await api<void>(`/api/v1/communities/${scope.communityId}/announcements/${selected.id}`, {
      method: 'DELETE',
      expectedStatus: 204,
      rejectRedirect: true,
      noRetry: true,
    });
    return { ok: true };
  } catch (error) {
    return failure(error);
  }
}
