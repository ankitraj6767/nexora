import type { CommunityView, CommunityVisibility } from './types';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$/;
const VISIBILITIES = new Set<CommunityVisibility>(['PUBLIC', 'RESTRICTED', 'PRIVATE']);
export type CommunitySettingsBase = {
  name: string;
  description: string | null;
  category: string | null;
  visibility: CommunityVisibility;
  approvalRequired: boolean;
  postApprovalRequired: boolean;
  memberInviteEnabled: boolean;
};
export type CommunitySettingsScope = {
  communityId: string;
  slug: string;
  viewerId: string;
  base: CommunitySettingsBase;
};
export type CommunitySettingsPatch = {
  name?: string;
  description?: string;
  category?: string;
  visibility?: CommunityVisibility;
  approvalRequired?: boolean;
  memberInviteEnabled?: boolean;
};
export function communitySettingsBase(view: CommunityView): CommunitySettingsBase {
  return {
    name: view.name,
    description: view.description ?? null,
    category: view.category ?? null,
    visibility: view.visibility,
    approvalRequired: view.approvalRequired,
    postApprovalRequired: view.postApprovalRequired,
    memberInviteEnabled: view.memberInviteEnabled,
  };
}
export function sameCommunitySettings(a: CommunitySettingsBase, b: CommunitySettingsBase): boolean {
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(
      (key) => a[key as keyof CommunitySettingsBase] === b[key as keyof CommunitySettingsBase],
    )
  );
}
function text(value: unknown, max: number) {
  return (
    value === undefined || (typeof value === 'string' && Array.from(value.trim()).length <= max)
  );
}
export function communitySettingsBody(
  scope: CommunitySettingsScope,
  changes: CommunitySettingsPatch,
): CommunitySettingsPatch | null {
  if (
    !scope?.base ||
    ![scope.communityId, scope.viewerId].every((v) => typeof v === 'string' && UUID.test(v)) ||
    typeof scope.slug !== 'string' ||
    !SLUG.test(scope.slug) ||
    !changes ||
    Object.keys(changes).some(
      (k) =>
        ![
          'name',
          'description',
          'category',
          'visibility',
          'approvalRequired',
          'memberInviteEnabled',
        ].includes(k),
    ) ||
    !text(changes.name, 120) ||
    changes.name?.trim() === '' ||
    !text(changes.description, 2000) ||
    !text(changes.category, 48) ||
    (changes.visibility !== undefined && !VISIBILITIES.has(changes.visibility)) ||
    (changes.approvalRequired !== undefined && typeof changes.approvalRequired !== 'boolean') ||
    (changes.memberInviteEnabled !== undefined && typeof changes.memberInviteEnabled !== 'boolean')
  )
    return null;
  const visibility = changes.visibility ?? scope.base.visibility;
  if (visibility === 'PRIVATE' && changes.approvalRequired === false) return null;
  const body: CommunitySettingsPatch = {
    ...(changes.name !== undefined ? { name: changes.name.trim() } : {}),
    ...(changes.description !== undefined ? { description: changes.description.trim() } : {}),
    ...(changes.category !== undefined ? { category: changes.category.trim() } : {}),
    ...(changes.visibility !== undefined ? { visibility: changes.visibility } : {}),
    ...(changes.approvalRequired !== undefined
      ? { approvalRequired: changes.approvalRequired }
      : {}),
    ...(changes.memberInviteEnabled !== undefined
      ? { memberInviteEnabled: changes.memberInviteEnabled }
      : {}),
  };
  return Object.keys(body).length ? body : null;
}
export function expectedCommunitySettings(
  base: CommunitySettingsBase,
  patch: CommunitySettingsPatch,
): CommunitySettingsBase {
  const visibility = patch.visibility ?? base.visibility;
  const desc =
    patch.description === undefined
      ? base.description
      : patch.description.trim() === ''
        ? null
        : patch.description.trim();
  const category =
    patch.category === undefined
      ? base.category
      : patch.category.trim() === ''
        ? null
        : patch.category.trim();
  return {
    ...base,
    name: patch.name ?? base.name,
    description: desc,
    category,
    visibility,
    approvalRequired: visibility === 'PRIVATE' || (patch.approvalRequired ?? base.approvalRequired),
    memberInviteEnabled: patch.memberInviteEnabled ?? base.memberInviteEnabled,
  };
}
export function exactCommunitySettingsOwner(
  view: CommunityView | undefined,
  scope: CommunitySettingsScope,
): view is CommunityView {
  return (
    view?.id === scope.communityId &&
    view.slug === scope.slug &&
    view.ownerId === scope.viewerId &&
    view.viewerRole === 'OWNER' &&
    view.canRead === true &&
    view.viewerBanned === false
  );
}
export function exactCommunitySettingsReceipt(
  view: CommunityView | undefined,
  scope: CommunitySettingsScope,
  patch: CommunitySettingsPatch,
): view is CommunityView {
  return (
    exactCommunitySettingsOwner(view, scope) &&
    sameCommunitySettings(communitySettingsBase(view), expectedCommunitySettings(scope.base, patch))
  );
}
