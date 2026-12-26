import type { CommunityView, CommunityVisibility } from './types';

export type CommunityCreateDraft = {
  expectedViewerId: string;
  slug: string;
  name: string;
  description?: string;
  visibility: CommunityVisibility;
  category?: string;
  approvalRequired: boolean;
  memberInviteEnabled: boolean;
};
export type CommunityCreateBody = Omit<CommunityCreateDraft, 'expectedViewerId'>;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$/;
const VISIBILITIES = new Set<CommunityVisibility>(['PUBLIC', 'RESTRICTED', 'PRIVATE']);
function optionalText(value: unknown, max: number) {
  return (
    value === undefined || (typeof value === 'string' && Array.from(value.trim()).length <= max)
  );
}
export function communityCreateBody(input: CommunityCreateDraft): CommunityCreateBody | null {
  if (
    !input ||
    typeof input.expectedViewerId !== 'string' ||
    !UUID.test(input.expectedViewerId) ||
    typeof input.slug !== 'string' ||
    !SLUG.test(input.slug) ||
    typeof input.name !== 'string' ||
    !input.name.trim() ||
    Array.from(input.name.trim()).length > 120 ||
    !VISIBILITIES.has(input.visibility) ||
    typeof input.approvalRequired !== 'boolean' ||
    typeof input.memberInviteEnabled !== 'boolean' ||
    !optionalText(input.description, 2000) ||
    !optionalText(input.category, 48)
  )
    return null;
  return {
    slug: input.slug,
    name: input.name.trim(),
    ...(input.description?.trim() ? { description: input.description.trim() } : {}),
    visibility: input.visibility,
    ...(input.category?.trim() ? { category: input.category.trim() } : {}),
    approvalRequired: input.visibility === 'PRIVATE' || input.approvalRequired,
    memberInviteEnabled: input.memberInviteEnabled,
  };
}
export function exactCommunityCreateReceipt(
  value: CommunityView | undefined,
  viewerId: string,
  body: CommunityCreateBody,
): value is CommunityView {
  return (
    !!value &&
    typeof value.id === 'string' &&
    UUID.test(value.id) &&
    value.slug === body.slug &&
    SLUG.test(value.slug) &&
    value.name === body.name &&
    (value.description ?? undefined) === body.description &&
    value.visibility === body.visibility &&
    (value.category ?? undefined) === body.category &&
    value.ownerId === viewerId &&
    value.viewerRole === 'OWNER' &&
    value.memberCount === 1 &&
    value.postCount === 0 &&
    value.approvalRequired === body.approvalRequired &&
    value.postApprovalRequired === false &&
    value.memberInviteEnabled === body.memberInviteEnabled &&
    value.viewerRequestPending === false &&
    value.viewerBanned === false &&
    value.canRead === true &&
    value.quarantined === false &&
    typeof value.createdAt === 'string' &&
    Number.isFinite(Date.parse(value.createdAt))
  );
}
