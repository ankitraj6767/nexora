export const editableGuideProfileFields = ['bio', 'pronouns', 'locationText'] as const;
type GuideField = (typeof editableGuideProfileFields)[number];
export type OwnProfileDraft = { userId: string; handle: string } & Record<GuideField, string>;

/** Only a full own-profile receipt can initialize editable personal information. Missing nullable
 * values on an authoritative self record are genuinely empty; a failed or foreign read is not. */
export function ownProfileDraft(value: unknown): OwnProfileDraft | null {
  if (!value || typeof value !== 'object') return null;
  const profile = value as Record<string, unknown>;
  if (
    profile.isSelf !== true ||
    typeof profile.userId !== 'string' ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(profile.userId) ||
    typeof profile.handle !== 'string' ||
    !profile.handle.trim()
  )
    return null;
  if (
    editableGuideProfileFields.some(
      (field) => profile[field] != null && typeof profile[field] !== 'string',
    )
  )
    return null;
  return {
    userId: profile.userId,
    handle: profile.handle,
    bio: typeof profile.bio === 'string' ? profile.bio : '',
    pronouns: typeof profile.pronouns === 'string' ? profile.pronouns : '',
    locationText: typeof profile.locationText === 'string' ? profile.locationText : '',
  };
}
