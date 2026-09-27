/**
 * Which languages have screens, and how a requested language maps onto them.
 *
 * Pure and dependency-free so the same rules run in a Server Component, a Server Action and the browser.
 *
 * <h2>Two different questions, deliberately answered separately</h2>
 * "Which catalogue do we render?" and "which direction does the page flow?" have different answers for
 * somebody who chose a language we have no copy for yet. Their chosen language decides the direction —
 * an Arabic or Urdu speaker's own posts, names and replies are right-to-left, and a mirrored layout is
 * what makes those read correctly — while the words on the buttons fall back to English until a
 * translation exists. `<html lang>` follows the *catalogue*, not the request, because it tells a screen
 * reader which voice to read the chrome in: announcing English strings with an Arabic voice is worse than
 * either on its own.
 */

/** Languages with a message catalogue. The first is the fallback for everything else. */
export const UI_LOCALES = ['en', 'hi'] as const;
export type UiLocale = (typeof UI_LOCALES)[number];
export const DEFAULT_LOCALE: UiLocale = 'en';

/**
 * A per-device language choice, for somebody who is not signed in (a signed-in account's saved preference
 * wins over it). Readable by the server on the first byte, like the theme cookie.
 */
export const LOCALE_COOKIE = 'nx_locale';

/** Scripts that run right to left. Matched on the primary language subtag. */
const RTL_LANGUAGES = new Set(['ar', 'ur', 'he', 'fa', 'ps', 'sd', 'yi', 'dv', 'ckb']);

/** The primary language subtag, lower-cased: `hi-IN` → `hi`, `zh-Hant-TW` → `zh`. */
export function primaryLanguage(tag: string | undefined | null): string | undefined {
  const first = tag?.trim().split(/[-_]/)[0]?.toLowerCase();
  return first && /^[a-z]{2,3}$/.test(first) ? first : undefined;
}

/** The catalogue to render for a requested language tag. */
export function uiLocaleFor(tag: string | undefined | null): UiLocale {
  const language = primaryLanguage(tag);
  return (UI_LOCALES as readonly string[]).includes(language ?? '')
    ? (language as UiLocale)
    : DEFAULT_LOCALE;
}

export function directionFor(tag: string | undefined | null): 'ltr' | 'rtl' {
  return RTL_LANGUAGES.has(primaryLanguage(tag) ?? '') ? 'rtl' : 'ltr';
}

/** A syntactically plausible BCP 47 tag, short enough for the API's `locale` field. */
export function isLanguageTag(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 35 &&
    /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(value)
  );
}

/**
 * The best tag from an `Accept-Language` header.
 *
 * Quality-sorted, and the first tag we have a catalogue for wins over an earlier one we do not — "fr,
 * hi;q=0.8" gets Hindi screens rather than English ones, because the reader told us they read Hindi and
 * we have no French. Only when nothing matches does the most-preferred tag win, so its direction still
 * applies.
 */
export function fromAcceptLanguage(header: string | null | undefined): string | undefined {
  if (!header) {
    return undefined;
  }
  const tags = header
    .split(',')
    .map((part, index) => {
      const [tag, ...params] = part.trim().split(';');
      const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
      return { tag: tag?.trim() ?? '', q: q ? Number(q.slice(2)) : 1, index };
    })
    .filter((entry) => isLanguageTag(entry.tag) && entry.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index);
  const supported = tags.find((entry) =>
    (UI_LOCALES as readonly string[]).includes(primaryLanguage(entry.tag) ?? ''),
  );
  return (supported ?? tags[0])?.tag;
}
