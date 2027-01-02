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
export function changedText(
  base: ProfileText,
  draft: TextValues,
  orderedLinks = false,
): Partial<TextValues> {
  const changes: Partial<TextValues> = {};
  for (const field of TEXT_FIELDS) {
    if (orderedLinks && (field === 'websiteUrl' || draft[field] === base.values[field])) continue;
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
  orderedLinks?: ProfileText['links'],
): boolean {
  if (base.userId !== actual.userId) return false;
  if (orderedLinks !== undefined && !sameLinks(orderedLinks, actual.links)) return false;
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

// Java String.strip, not JavaScript trim (which strips additional characters such as NBSP).
const javaSpace = (code: number) =>
  (code >= 9 && code <= 13) ||
  (code >= 28 && code <= 32) ||
  code === 0x1680 ||
  (code >= 0x2000 && code <= 0x2006) ||
  (code >= 0x2008 && code <= 0x200a) ||
  [0x2028, 0x2029, 0x205f, 0x3000].includes(code);
function strip(value: string, removable: (code: number) => boolean): string {
  let start = 0;
  let end = value.length;
  while (start < end && removable(value.charCodeAt(start))) start++;
  while (end > start && removable(value.charCodeAt(end - 1))) end--;
  return value.slice(start, end);
}
export function normalizeLinks(raw: unknown): {
  links: ProfileText['links'];
  errors: Record<string, string>;
} {
  const errors: Record<string, string> = {};
  const links: ProfileText['links'] = [];
  if (!Array.isArray(raw) || raw.length > 5)
    return { links, errors: { links: 'Add up to 5 links.' } };
  for (const [i, item] of (raw as unknown[]).entries()) {
    const row = item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
    const field = `links[${i}]`;
    if (!row || typeof row.url !== 'string' || typeof row.label !== 'string') {
      errors.links = 'Review your profile links.';
      continue;
    }
    // The native URL rule subsequently applies Java trim after strip. Native URI validation remains authoritative.
    const strippedUrl = strip(row.url, javaSpace);
    const url = strip(strippedUrl, (code) => code <= 32);
    const label = strip(row.label, javaSpace);
    if (!strippedUrl && !label) continue;
    if (!url) errors[`${field}.url`] = "Add the link's address.";
    else if (row.url.length > 500) errors[`${field}.url`] = 'Use up to 500 characters.';
    if (row.label.length > 200 || [...label].length > 40)
      errors[`${field}.label`] = 'Keep the label to 40 characters.';
    // Backend validates Unicode controls, URL grammar and case-insensitive uniqueness.
    links.push({ url, label });
  }
  return { links, errors };
}
