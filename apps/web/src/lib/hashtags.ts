/**
 * Hashtag helpers shared by the post body, search, trending and the `/tags/[tag]` page.
 *
 * The server stores hashtags without the `#` and matches them case-insensitively; the URL follows the same
 * rule (lower-cased, no `#`), so `#Cycling` and `#cycling` share one page and one canonical URL.
 */

// Native LinearScanner hashtag grammar (Unicode letter, decimal digit, underscore,
// and non-spacing/spacing combining marks attached to a letter). No NFC or rekeying.
const LETTER = /^\p{L}$/u;
const DIGIT = /^\p{Nd}$/u;
const LETTER_MARK = /^[\p{Mn}\p{Mc}]$/u;

// Java String.strip() uses Character.isWhitespace, not ECMAScript trim (e.g. NBSP).
function javaWhitespace(code: number): boolean {
  return (
    (code >= 0x09 && code <= 0x0d) ||
    (code >= 0x1c && code <= 0x20) ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x2006) ||
    (code >= 0x2008 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x205f ||
    code === 0x3000
  );
}
function stripNativeWhitespace(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && javaWhitespace(value.charCodeAt(start))) start++;
  while (end > start && javaWhitespace(value.charCodeAt(end - 1))) end--;
  return value.slice(start, end);
}

/** `#Cycling` → `cycling`, or null when it is not a usable tag. */
export function normaliseTag(raw: string | undefined | null): string | null {
  if (typeof raw !== 'string') return null;
  const value = stripNativeWhitespace(raw).replace(/^#/, '');
  // The native limit applies to the raw UTF-16 value, before ROOT lower-casing.
  if (!value || value.length > 100) return null;
  let hasLetter = false;
  let attached = false;
  for (const point of value) {
    if (LETTER.test(point)) {
      hasLetter = true;
      attached = true;
    } else if (DIGIT.test(point) || point === '_') {
      attached = false;
    } else if (!attached || !LETTER_MARK.test(point)) {
      return null;
    }
  }
  return hasLetter ? value.toLowerCase() : null;
}

/** The tag page for a term, or null when the term is not a hashtag (trending also carries plain words). */
export function tagHref(term: string | undefined | null): string | null {
  if (typeof term !== 'string' || !stripNativeWhitespace(term).startsWith('#')) {
    return null;
  }
  const tag = normaliseTag(term);
  return tag ? `/tags/${encodeURIComponent(tag)}` : null;
}

/** For a value known to be a tag with or without its `#`. */
export function tagPath(tag: string): string {
  return `/tags/${encodeURIComponent(normaliseTag(tag) ?? tag.replace(/^#/, ''))}`;
}
