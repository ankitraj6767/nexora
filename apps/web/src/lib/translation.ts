import { primarySubtag } from './content-languages';
import type { TranslationView } from './types';

/**
 * "See translation" rules (brief §56), kept free of React so they can be unit-tested.
 *
 * The server translates (`POST /api/v1/translations`) only when `capabilities.translation` is on; these decide
 * when a client offers it and how the attribution reads.
 */

/** What the reader reads in, as primary subtags: their content languages, else their app language. */
export function readingLanguages(
  contentLanguages: readonly string[] | undefined,
  locale: string | undefined,
): string[] {
  const chosen = (contentLanguages ?? []).map(primarySubtag).filter(Boolean);
  if (chosen.length > 0) {
    return [...new Set(chosen)];
  }
  const own = locale ? primarySubtag(locale) : '';
  return own ? [own] : [];
}

/**
 * Whether to offer a translation of text in `language`.
 *
 * Only for text whose language is known and is not one the reader reads. Unknown language (`undefined`, blank,
 * `und`) offers nothing: the button would be a guess, and on most posts a wrong one.
 */
export function offersTranslation(
  language: string | undefined | null,
  reading: readonly string[],
): boolean {
  const code = language ? primarySubtag(language) : '';
  if (!code || code === 'und' || code === 'zxx' || code === 'mul') {
    return false;
  }
  if (reading.length === 0) {
    return false;
  }
  return !reading.includes(code);
}

const PROVIDER_NAMES: Record<string, string> = {
  libretranslate: 'LibreTranslate',
  deepl: 'DeepL',
  google: 'Google Translate',
};

/** The provider's own product name for the attribution; an unknown id is shown as sent. */
export function providerDisplayName(provider: string | null | undefined): string {
  if (!provider) {
    return '';
  }
  return PROVIDER_NAMES[provider] ?? provider;
}

/** A language's name in the reader's language (`hi` → "Hindi" / "हिन्दी"); the code when `Intl` cannot say. */
export function languageDisplayName(
  code: string | null | undefined,
  displayLocale: string,
): string {
  if (!code) {
    return '';
  }
  try {
    const names = new Intl.DisplayNames([displayLocale], { type: 'language' });
    return names.of(code) ?? code;
  } catch {
    return code;
  }
}

const MAX_CACHED_TRANSLATIONS = 64;

/** Keeps recent exact revisions for this page session, never the entire edit history. */
export class TranslationRevisionCache {
  private readonly entries = new Map<string, TranslationView>();

  get(key: string): TranslationView | undefined {
    return this.entries.get(key);
  }

  set(key: string, value: TranslationView): void {
    this.entries.delete(key);
    this.entries.set(key, value);
    if (this.entries.size > MAX_CACHED_TRANSLATIONS) {
      const oldest = this.entries.keys().next();
      if (!oldest.done) this.entries.delete(oldest.value);
    }
  }
}

/**
 * The automatic-translation budget for one page session: at most `limit` requests, at most `concurrency` in flight.
 * Automatic translation spends the reader's hourly allowance and the deployment's provider quota, so a long scroll
 * must not turn into an unbounded burst — past the budget the manual button remains.
 */
export class AutoTranslateBudget {
  private started = 0;
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(
    private readonly limit: number,
    private readonly concurrency: number,
  ) {}

  /** Runs `task` within the budget, or returns null without running it when the budget is spent. */
  async run<T>(task: () => Promise<T>): Promise<T | null> {
    if (this.started >= this.limit) {
      return null;
    }
    this.started += 1;
    if (this.active >= this.concurrency) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
      this.waiting.shift()?.();
    }
  }

  get remaining(): number {
    return Math.max(0, this.limit - this.started);
  }
}
