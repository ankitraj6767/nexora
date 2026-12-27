export const REPLY_OPTIONS = [
  { value: 'EVERYONE', label: 'Anyone who can view' },
  { value: 'FOLLOWERS', label: 'Followers' },
  { value: 'FRIENDS', label: 'Friends' },
  { value: 'MENTIONED', label: 'People mentioned in the post' },
  { value: 'NO_ONE', label: 'No other people' },
] as const;
type ReplySetting = (typeof REPLY_OPTIONS)[number]['value'];
export type PostPrivacy = { replySettings: ReplySetting; allowReshare: boolean };
export const DEFAULT_PRIVACY: PostPrivacy = { replySettings: 'EVERYONE', allowReshare: true };
export function checkedPrivacy(raw: unknown): PostPrivacy | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const v = raw as Record<string, unknown>;
  const setting = REPLY_OPTIONS.find((option) => option.value === v.replySettings);
  return setting && typeof v.allowReshare === 'boolean'
    ? { replySettings: setting.value, allowReshare: v.allowReshare }
    : null;
}
export function pageReplyScopeAllowed(value: ReplySetting) {
  return value === 'EVERYONE' || value === 'MENTIONED' || value === 'NO_ONE';
}
export function privacyFormValue(
  data: FormData,
): { status: 'absent' | 'invalid' } | { status: 'ready'; privacy: PostPrivacy } {
  const values = data.getAll('postPrivacy');
  if (values.length === 0) return { status: 'absent' };
  const raw = values[0];
  if (values.length !== 1 || typeof raw !== 'string' || raw.length > 500)
    return { status: 'invalid' };
  try {
    const privacy = checkedPrivacy(JSON.parse(raw));
    return privacy ? { status: 'ready', privacy } : { status: 'invalid' };
  } catch {
    return { status: 'invalid' };
  }
}
