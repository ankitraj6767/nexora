/**
 * Content languages — the languages somebody reads posts in (V1073), as opposed to the interface locale.
 *
 * `CONTENT_LANGUAGES` mirrors `identity.api.ContentLanguages.SUPPORTED` on the server, which refuses anything else
 * (`contentLanguages` / `UNSUPPORTED`); keep the two in step. Order matters: the list is most preferred first.
 */
export const CONTENT_LANGUAGES = [
  'en',
  'hi',
  'bn',
  'ta',
  'te',
  'mr',
  'gu',
  'kn',
  'ml',
  'pa',
  'or',
  'as',
  'ur',
  'ne',
  'si',
  'ar',
  'fa',
  'he',
  'tr',
  'es',
  'pt',
  'fr',
  'de',
  'it',
  'nl',
  'pl',
  'ru',
  'uk',
  'ro',
  'el',
  'sv',
  'id',
  'ms',
  'tl',
  'th',
  'vi',
  'zh',
  'ja',
  'ko',
  'sw',
] as const;

/** The server's `ContentLanguages.MAX`. */
export const MAX_CONTENT_LANGUAGES = 10;

const SUPPORTED = new Set<string>(CONTENT_LANGUAGES);

export function isContentLanguage(code: string): boolean {
  return SUPPORTED.has(code);
}

/** `hi-IN` → `hi`, lower-cased; the comparison the server makes. */
export function primarySubtag(tag: string): string {
  return tag.trim().split(/[-_]/)[0]?.toLowerCase() ?? '';
}

/**
 * The list as the server would store it: primary subtags, supported only, first occurrence kept, at most ten.
 * Used to seed a picker from an arbitrary value (the device language, say) without sending something refused.
 */
export function normaliseContentLanguages(tags: readonly string[]): string[] {
  const out: string[] = [];
  for (const tag of tags) {
    const code = primarySubtag(tag);
    if (isContentLanguage(code) && !out.includes(code)) {
      out.push(code);
    }
    if (out.length === MAX_CONTENT_LANGUAGES) break;
  }
  return out;
}

/** Adds a language at the end, or removes it. Refuses to grow past the maximum. */
export function toggleContentLanguage(list: readonly string[], code: string): string[] {
  if (list.includes(code)) return list.filter((item) => item !== code);
  if (list.length >= MAX_CONTENT_LANGUAGES || !isContentLanguage(code)) return [...list];
  return [...list, code];
}

/** Moves the item at `index` by `delta` places, clamped to the list. */
export function moveItem<T>(list: readonly T[], index: number, delta: number): T[] {
  const next = [...list];
  const target = index + delta;
  if (index < 0 || index >= next.length || target < 0 || target >= next.length) return next;
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item as T);
  return next;
}

export function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

/**
 * Each language named in `displayLocale` and in itself, so a reader can find their own whatever language the page
 * is in. Falls back to the code where the runtime has no name.
 */
export function contentLanguageLabel(code: string, displayLocale = 'en'): string {
  let here = code;
  let own = code;
  try {
    here = new Intl.DisplayNames([displayLocale, 'en'], { type: 'language' }).of(code) ?? code;
  } catch {
    here = code;
  }
  try {
    own = new Intl.DisplayNames([code], { type: 'language' }).of(code) ?? code;
  } catch {
    own = code;
  }
  return own && own !== here ? `${here} — ${own}` : here;
}

export function contentLanguageOptions(displayLocale = 'en'): { value: string; label: string }[] {
  return CONTENT_LANGUAGES.map((code) => ({
    value: code,
    label: contentLanguageLabel(code, displayLocale),
  }));
}
