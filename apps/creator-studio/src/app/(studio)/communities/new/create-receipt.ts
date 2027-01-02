import { isUuid } from '../../content/post-receipt';
import { instantKey } from '../../content/scheduled/scheduled-receipt';
import { isNativeCommunityName, PRESENTATION_LIMITS } from '../[communityId]/presentation-receipt';

export const VISIBILITIES = ['PUBLIC', 'RESTRICTED', 'PRIVATE'] as const;
type Visibility = (typeof VISIBILITIES)[number];
export type CommunityDraft = {
  slug: string;
  name: string;
  description: string;
  category: string;
  visibility: Visibility | '';
  approvalRequired: boolean;
  postApprovalRequired: boolean;
  memberInviteEnabled: boolean;
};
type CreateBody = Omit<CommunityDraft, 'visibility'> & { visibility: Visibility };
const SLUG = /^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$/;
function nativeTrim(value: string): string {
  let start = 0,
    end = value.length;
  while (start < end && value.charCodeAt(start) <= 32) start++;
  while (end > start && value.charCodeAt(end - 1) <= 32) end--;
  return value.slice(start, end);
}
export function createBody(draft: CommunityDraft): CreateBody | null {
  if (
    !draft ||
    typeof draft.slug !== 'string' ||
    SLUG.exec(draft.slug)?.[0] !== draft.slug ||
    !isNativeCommunityName(draft.name) ||
    draft.name.length > PRESENTATION_LIMITS.name ||
    typeof draft.description !== 'string' ||
    draft.description.length > PRESENTATION_LIMITS.description ||
    typeof draft.category !== 'string' ||
    draft.category.length > PRESENTATION_LIMITS.category ||
    !VISIBILITIES.some((v) => v === draft.visibility) ||
    typeof draft.approvalRequired !== 'boolean' ||
    typeof draft.postApprovalRequired !== 'boolean' ||
    typeof draft.memberInviteEnabled !== 'boolean'
  )
    return null;
  const visibility = draft.visibility;
  if (!visibility) return null;
  return {
    slug: draft.slug,
    name: nativeTrim(draft.name),
    description: nativeTrim(draft.description),
    category: nativeTrim(draft.category),
    visibility,
    approvalRequired: visibility === 'PRIVATE' || draft.approvalRequired,
    postApprovalRequired: draft.postApprovalRequired,
    memberInviteEnabled: draft.memberInviteEnabled,
  };
}
export function createdCommunity(
  raw: unknown,
  actor: string,
  body: CreateBody,
): { id: string; slug: string } | null {
  const c =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  if (
    !c ||
    !isUuid(c.id) ||
    c.slug !== body.slug ||
    c.name !== body.name ||
    (c.description ?? '') !== body.description ||
    (c.category ?? '') !== body.category ||
    c.visibility !== body.visibility ||
    c.ownerId !== actor ||
    c.viewerRole !== 'OWNER' ||
    c.memberCount !== 1 ||
    c.postCount !== 0 ||
    c.approvalRequired !== body.approvalRequired ||
    c.postApprovalRequired !== body.postApprovalRequired ||
    c.memberInviteEnabled !== body.memberInviteEnabled ||
    c.viewerBanned !== false ||
    c.viewerRequestPending !== false ||
    c.canRead !== true ||
    c.quarantined !== false ||
    !instantKey(c.createdAt)
  )
    return null;
  return { id: c.id, slug: body.slug };
}
