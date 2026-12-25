import type { ProfileLink } from '@/lib/types';
import { linksToSave, MAX_PROFILE_LINKS } from '@/lib/profile-links';

/** Reject malformed arrays rather than filtering away somebody's existing link rows. */
export function readProfileLinks(value: unknown, editor = false): ProfileLink[] | null {
  if (!Array.isArray(value) || value.length > MAX_PROFILE_LINKS) return null;
  const rows: unknown[] = value;
  const links: ProfileLink[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || !('url' in row) || typeof row.url !== 'string')
      return null;
    const label = 'label' in row ? row.label : undefined;
    if (label !== undefined && label !== null && typeof label !== 'string') return null;
    if (
      !editor &&
      (!row.url?.trim() ||
        row.url !== row.url.trim() ||
        (typeof label === 'string' && label !== label.trim()))
    )
      return null;
    links.push({ url: row.url, ...(typeof label === 'string' ? { label } : {}) });
  }
  return editor ? linksToSave(links) : links;
}
export function parseProfileLinks(raw: FormDataEntryValue | null): ProfileLink[] | null {
  if (typeof raw !== 'string' || raw.length > 32768) return null;
  try {
    return readProfileLinks(JSON.parse(raw), true);
  } catch {
    return null;
  }
}
export function exactProfileLinks(value: unknown, expected: ProfileLink[]): boolean {
  const links = readProfileLinks(value);
  return links !== null && JSON.stringify(links) === JSON.stringify(expected);
}
