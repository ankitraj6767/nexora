import type { CommunityView } from './types';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A visible community shell can be reported by an authenticated non-owner. Restricted shell
 * visibility is not the same as contents access. Private notices require current active membership. */
export function communityReportOwner(community: CommunityView, viewerId: string): string | null {
  if (
    typeof viewerId !== 'string' ||
    !UUID.test(viewerId) ||
    typeof community?.id !== 'string' ||
    !UUID.test(community.id) ||
    typeof community.ownerId !== 'string' ||
    !UUID.test(community.ownerId) ||
    community.ownerId === viewerId ||
    community.viewerRole === 'OWNER' ||
    !['PUBLIC', 'RESTRICTED', 'PRIVATE'].includes(community.visibility)
  )
    return null;
  if (
    community.visibility === 'PRIVATE' &&
    (!['MEMBER', 'MODERATOR'].includes(community.viewerRole ?? '') ||
      community.viewerBanned !== false ||
      community.canRead !== true)
  )
    return null;
  return community.ownerId;
}
