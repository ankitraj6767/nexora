/**
 * Hashtag helpers shared by the post body, search, trending and the `/tags/[tag]` page.
 *
 * The server stores hashtags without the `#` and matches them case-insensitively; the URL follows the same
 * rule (lower-cased, no `#`), so `#Cycling` and `#cycling` share one page and one canonical URL.
 */

/** Letters, marks and numbers in any script, plus underscore — Devanagari tags are as valid as Latin ones. */
const TAG = /^[\p{L}\p{M}\p{N}_]{1,100}$/u;

/** `#Cycling` → `cycling`, or null when it is not a usable tag. */
export function normaliseTag(raw: string | undefined | null): string | null {
  const value = raw?.trim().replace(/^#/, '').toLocaleLowerCase();
  return value && TAG.test(value) ? value : null;
}

/** The tag page for a term, or null when the term is not a hashtag (trending also carries plain words). */
export function tagHref(term: string | undefined | null): string | null {
  if (!term?.trim().startsWith('#')) {
    return null;
  }
  const tag = normaliseTag(term);
  return tag ? `/tags/${encodeURIComponent(tag)}` : null;
}

/** For a value known to be a tag with or without its `#`. */
export function tagPath(tag: string): string {
  return `/tags/${encodeURIComponent(normaliseTag(tag) ?? tag.replace(/^#/, ''))}`;
}
