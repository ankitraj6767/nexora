import type { ProfileBirthday, ProfileLink } from './types';

/**
 * Profile links and birthday (V1074): the client half of `ProfileLinkRules` and `PublicWebUrls`, so the form can
 * say what is wrong before a round trip. The server is still the authority and applies the same rules.
 */

/** `ProfileLinkRules.MAX_LINKS`. */
export const MAX_PROFILE_LINKS = 5;
/** `ProfileLinkRules.LABEL_MAX`, in code points. */
export const LINK_LABEL_MAX = 40;
/** `PublicWebUrls.MAX_LENGTH`. */
export const LINK_URL_MAX = 500;

export type LinkProblem = 'required' | 'invalid' | 'duplicate' | 'labelTooLong';

/** Mirrors `PublicWebUrls.httpOrHttps`: absolute http(s), a dotted host, no credentials, no whitespace. */
export function isValidProfileUrl(raw: string): boolean {
  const value = raw.trim();
  if (value === '' || value.length > LINK_URL_MAX || /\s/.test(value)) return false;
  if (!/^https?:\/\//i.test(value)) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.username !== '' || url.password !== '' || /^https?:\/\/[^/?#]*@/i.test(value))
    return false;
  return url.hostname.includes('.');
}

/**
 * The first problem with each row, by index (`undefined` for a row that is fine). A row with neither URL nor label
 * is an empty editor row: fine, and dropped by {@link linksToSave}.
 */
export function linkProblems(links: readonly ProfileLink[]): (LinkProblem | undefined)[] {
  const seen = new Set<string>();
  return links.map((link) => {
    const url = link.url.trim();
    const label = (link.label ?? '').trim();
    if (url === '' && label === '') return undefined;
    if (url === '') return 'required';
    if (!isValidProfileUrl(url)) return 'invalid';
    const key = url.toLowerCase();
    if (seen.has(key)) return 'duplicate';
    seen.add(key);
    if ([...label].length > LINK_LABEL_MAX) return 'labelTooLong';
    return undefined;
  });
}

/** What the PATCH sends: trimmed, empty rows dropped, blank labels omitted. */
export function linksToSave(links: readonly ProfileLink[]): ProfileLink[] {
  return links
    .map((link) => ({ url: link.url.trim(), label: (link.label ?? '').trim() }))
    .filter((link) => link.url !== '' || link.label !== '')
    .map((link) => (link.label === '' ? { url: link.url } : { url: link.url, label: link.label }));
}

/** The address as shown when there is no label: scheme and a trailing slash stripped. The href keeps both. */
export function linkDisplay(link: ProfileLink): string {
  const label = link.label?.trim();
  if (label) return label;
  return link.url.replace(/^https?:\/\//i, '').replace(/\/$/, '');
}

/**
 * The birthday for display in `locale` — "4 July" or "4 July 1990". Formatted in UTC from a fixed date so the day
 * never shifts with the reader's zone; a year-less birthday uses a leap year so 29 February is representable.
 */
export function formatBirthday(birthday: ProfileBirthday, locale: string): string {
  const { month, day, year } = birthday;
  const date = new Date(Date.UTC(year ?? 2000, month - 1, day));
  try {
    return new Intl.DateTimeFormat(locale, {
      day: 'numeric',
      month: 'long',
      ...(year !== undefined ? { year: 'numeric' } : {}),
      timeZone: 'UTC',
    }).format(date);
  } catch {
    return year !== undefined ? `${year}-${pad(month)}-${pad(day)}` : `${pad(month)}-${pad(day)}`;
  }
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}
