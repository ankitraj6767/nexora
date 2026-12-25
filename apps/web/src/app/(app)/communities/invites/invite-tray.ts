import { api } from '@/lib/api';
import type { CommunityInviteView, JoinRequestView, ProfileView } from '@/lib/types';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$/;
const exact = { expectedStatus: 200, rejectRedirect: true };
const uuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const instant = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value));

function invite(value: unknown): value is CommunityInviteView {
  return (
    record(value) &&
    uuid(value.id) &&
    uuid(value.communityId) &&
    typeof value.communitySlug === 'string' &&
    SLUG.test(value.communitySlug) &&
    typeof value.communityName === 'string' &&
    value.communityName.trim() !== '' &&
    typeof value.communityVisibility === 'string' &&
    ['PUBLIC', 'RESTRICTED', 'PRIVATE'].includes(value.communityVisibility) &&
    typeof value.communityMemberCount === 'number' &&
    Number.isSafeInteger(value.communityMemberCount) &&
    value.communityMemberCount >= 0 &&
    uuid(value.inviterId) &&
    (value.inviterHandle == null || typeof value.inviterHandle === 'string') &&
    value.state === 'PENDING' &&
    instant(value.createdAt)
  );
}
function request(value: unknown, viewerId: string | null): value is JoinRequestView {
  return (
    viewerId !== null &&
    record(value) &&
    uuid(value.id) &&
    uuid(value.communityId) &&
    value.userId === viewerId &&
    value.state === 'PENDING' &&
    instant(value.createdAt) &&
    (value.message == null || typeof value.message === 'string')
  );
}
function rows<T extends { id: string }>(
  value: unknown,
  valid: (value: unknown) => value is T,
): T[] | null {
  if (
    !Array.isArray(value) ||
    !value.every(valid) ||
    new Set(value.map((item) => item.id)).size !== value.length
  )
    return null;
  return value;
}

/** Keep the two authorized lists independent. A rejected, malformed, or bounded-scan-unavailable
 * list is unknown, never a confirmed empty tray. No extra read of a private community. */
export async function readCommunityInviteTray() {
  const [incoming, outgoing, me] = await Promise.all([
    api<unknown>('/api/v1/communities/invites?limit=50', exact).catch(() => null),
    api<unknown>('/api/v1/communities/join-requests/mine?limit=50', exact).catch(() => null),
    api<ProfileView>('/api/v1/users/me', exact).catch(() => null),
  ]);
  const viewerId = uuid(me?.userId) ? me.userId : null;
  return {
    invites: rows(incoming, invite),
    requests: rows(outgoing, (value): value is JoinRequestView => request(value, viewerId)),
    viewerId,
  };
}
