'use server';

import { api, ApiError } from '@/lib/api';
import {
  exactRosterAuthority,
  exactSelectedMember,
  validMemberCommand,
  type MemberCommand,
  type MemberScope,
} from '@/lib/community-member-receipt';
import type { CommunityMemberView, CommunityView, Page, ProfileView } from '@/lib/types';
import type { ActionResult } from '../actions';

/** Only the exact elected actor and currently-visible selected roster row may reach the native
 * mutation. The backend's current transactional rank/membership checks remain authoritative. */
export async function mutateCommunityMember(
  scope: MemberScope,
  requested: MemberCommand,
): Promise<ActionResult & { unconfirmed?: boolean }> {
  const unknown = { ok: false, unconfirmed: true } as const;
  const command = validMemberCommand(scope, requested);
  if (!command) return unknown;
  const read = { expectedStatus: 200, rejectRedirect: true } as const;
  try {
    const viewer = await api<ProfileView>('/api/v1/users/me', read);
    if (viewer?.userId !== scope.viewerId) return unknown;
    const community = await api<CommunityView>(`/api/v1/communities/${scope.communityId}`, read);
    if (!exactRosterAuthority(scope, community)) return unknown;
    const query = new URLSearchParams({ limit: '30' });
    if (scope.cursor) query.set('cursor', scope.cursor);
    const roster = await api<Page<CommunityMemberView>>(
      `/api/v1/communities/${scope.communityId}/members?${query}`,
      read,
    );
    if (!exactSelectedMember(scope, roster?.items)) return unknown;
  } catch {
    return unknown;
  }
  const write = { expectedStatus: 204, rejectRedirect: true, noRetry: true } as const;
  try {
    if (command.kind === 'role') {
      await api<void>(`/api/v1/communities/${scope.communityId}/members/${scope.memberId}/role`, {
        method: 'PUT',
        body: { role: command.role },
        ...write,
      });
    } else if (command.kind === 'ban') {
      await api<void>(`/api/v1/communities/${scope.communityId}/bans`, {
        method: 'POST',
        body: { userId: scope.memberId, ...(command.reason ? { reason: command.reason } : {}) },
        ...write,
      });
    } else {
      await api<void>(`/api/v1/communities/${scope.communityId}/members/${scope.memberId}`, {
        method: 'DELETE',
        ...(command.reason ? { body: { reason: command.reason } } : {}),
        ...write,
      });
    }
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError && [400, 422].includes(error.status))
      return { ok: false, error: error.message };
    return unknown;
  }
}
