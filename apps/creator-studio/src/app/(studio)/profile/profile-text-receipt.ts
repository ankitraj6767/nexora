import { isUuid } from '../content/post-receipt';
export const TEXT_FIELDS = [
  'displayName',
  'bio',
  'pronouns',
  'locationText',
  'websiteUrl',
  'workplace',
  'education',
] as const;
export type TextField = (typeof TEXT_FIELDS)[number];
export type TextValues = Record<TextField, string>;
export type ProfileText = {
  userId: string;
  values: TextValues;
  links: { url: string; label: string }[];
};
export function profileText(raw: unknown): ProfileText | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (
    value.isSelf !== true ||
    !isUuid(value.userId) ||
    typeof value.displayName !== 'string' ||
    !value.displayName ||
    !Array.isArray(value.links) ||
    value.links.length > 5
  )
    return null;
  const values = {} as TextValues;
  for (const field of TEXT_FIELDS) {
    const text = value[field];
    if (text != null && typeof text !== 'string') return null;
    values[field] = typeof text === 'string' ? text : '';
  }
  const links: ProfileText['links'] = [];
  for (const item of value.links as unknown[]) {
    if (!item || typeof item !== 'object') return null;
    const link = item as Record<string, unknown>;
    if (
      typeof link.url !== 'string' ||
      !link.url ||
      (link.label != null && typeof link.label !== 'string')
    )
      return null;
    links.push({ url: link.url, label: typeof link.label === 'string' ? link.label : '' });
  }
  if (values.websiteUrl !== (links[0]?.url ?? '')) return null;
  return { userId: value.userId, values, links };
}

export function validProfileBase(base: unknown): base is ProfileText {
  if (!base || typeof base !== 'object') return false;
  const value = base as Record<string, unknown>;
  if (
    !isUuid(value.userId) ||
    !value.values ||
    typeof value.values !== 'object' ||
    !Array.isArray(value.links)
  )
    return false;
  const values = value.values as Record<string, unknown>;
  return (
    TEXT_FIELDS.every((field) => typeof values[field] === 'string') &&
    profileText({ ...values, userId: value.userId, isSelf: true, links: value.links }) !== null
  );
}
export function changedText(base: ProfileText, draft: TextValues): Partial<TextValues> {
  const changes: Partial<TextValues> = {};
  for (const field of TEXT_FIELDS) {
    const normalized = draft[field].trim();
    if (normalized !== base.values[field]) changes[field] = normalized;
  }
  return changes;
}
export function sameLinks(a: ProfileText['links'], b: ProfileText['links']): boolean {
  return (
    a.length === b.length &&
    a.every((link, i) => link.url === b[i]?.url && link.label === b[i]?.label)
  );
}
/** Mirror the documented legacy first-link behavior; later links and labels are preserved. */
export function linksAfterWebsite(base: ProfileText, website: string): ProfileText['links'] {
  if (
    website === base.values.websiteUrl ||
    base.links[0]?.url.toLowerCase() === website.toLowerCase()
  )
    return base.links;
  if (!website) return base.links.slice(1);
  return [
    { url: website, label: '' },
    ...base.links.slice(1).filter((link) => link.url.toLowerCase() !== website.toLowerCase()),
  ].slice(0, 5);
}
export function matchesTextMutation(
  base: ProfileText,
  changes: Partial<TextValues>,
  actual: ProfileText,
): boolean {
  if (base.userId !== actual.userId) return false;
  for (const field of TEXT_FIELDS) {
    const expected = changes[field];
    if (expected === undefined) continue;
    if (field === 'websiteUrl') {
      const links = linksAfterWebsite(base, expected);
      if (!sameLinks(links, actual.links) || actual.values.websiteUrl !== (links[0]?.url ?? ''))
        return false;
    } else if (actual.values[field] !== expected) return false;
  }
  return true;
}
