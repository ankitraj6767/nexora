'use server';
import { api, ApiError } from '@/lib/api';
import {
  exactModerationAuthority,
  exactPendingRequest,
  exactActiveBan,
  validJoinScope,
  validUnbanScope,
  type ModerationScope,
  type JoinDecisionScope,
  type UnbanScope,
} from '@/lib/community-moderation-receipt';
import type {
  CommunityView,
  ProfileView,
  Page,
  JoinRequestView,
  CommunityBanView,
} from '@/lib/types';
import type { ActionResult } from '../actions';
type Result = ActionResult & { unconfirmed?: boolean };
const unknown = { ok: false, unconfirmed: true } as const;
const read = { expectedStatus: 200, rejectRedirect: true } as const,
  write = { expectedStatus: 204, rejectRedirect: true, noRetry: true } as const;
async function currentAuthority(scope: ModerationScope): Promise<CommunityView | null> {
  try {
    const viewer = await api<ProfileView>('/api/v1/users/me', read);
    if (viewer?.userId !== scope.viewerId) return null;
    const community = await api<CommunityView>(`/api/v1/communities/${scope.communityId}`, read);
    return exactModerationAuthority(scope, community) ? community : null;
  } catch {
    return null;
  }
}
function failure(error: unknown): Result {
  return error instanceof ApiError && [400, 422].includes(error.status)
    ? { ok: false, error: error.message }
    : unknown;
}
async function decide(
  scope: JoinDecisionScope,
  decision: 'approve' | 'deny',
  reason = '',
): Promise<Result> {
  if (!validJoinScope(scope) || typeof reason !== 'string' || reason.trim().length > 500)
    return unknown;
  const current = await currentAuthority(scope);
  if (!current) return unknown;
  if (decision === 'approve' && current.quarantined !== false)
    return { ok: false, error: 'This community cannot approve new members while under review.' };
  try {
    const query = new URLSearchParams({ limit: '20' });
    if (scope.cursor) query.set('cursor', scope.cursor);
    const requests = await api<Page<JoinRequestView>>(
      `/api/v1/communities/${scope.communityId}/join-requests?${query}`,
      read,
    );
    if (!exactPendingRequest(scope, requests?.items)) return unknown;
  } catch {
    return unknown;
  }
  try {
    if (decision === 'approve')
      await api<void>(
        `/api/v1/communities/${scope.communityId}/join-requests/${scope.requestId}/approve`,
        { method: 'POST', ...write },
      );
    else
      await api<void>(
        `/api/v1/communities/${scope.communityId}/join-requests/${scope.requestId}/deny`,
        { method: 'POST', ...(reason.trim() ? { body: { reason: reason.trim() } } : {}), ...write },
      );
    return { ok: true };
  } catch (error) {
    return failure(error);
  }
}
export async function approveJoinRequest(scope: JoinDecisionScope): Promise<Result> {
  return decide(scope, 'approve');
}
export async function denyJoinRequest(scope: JoinDecisionScope, reason: string): Promise<Result> {
  return decide(scope, 'deny', reason);
}
export async function unbanMember(scope: UnbanScope): Promise<Result> {
  if (!validUnbanScope(scope) || !(await currentAuthority(scope))) return unknown;
  try {
    const bans = await api<CommunityBanView[]>(
      `/api/v1/communities/${scope.communityId}/bans?limit=25`,
      read,
    );
    if (!exactActiveBan(scope, bans)) return unknown;
  } catch {
    return unknown;
  }
  try {
    // Preflight is not an atomic incarnation lock. Until the backend conditional contract is available,
    // the existing limited active-ban control remains the only action and no replay is inferred.
    await api<void>(`/api/v1/communities/${scope.communityId}/bans/${scope.userId}`, {
      method: 'DELETE',
      ...write,
    });
    return { ok: true };
  } catch (error) {
    return failure(error);
  }
}
