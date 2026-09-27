import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import { api } from '@/lib/api';
import { ACCESS_COOKIE } from '@/lib/session';
import {
  LOCALE_COOKIE,
  directionFor,
  fromAcceptLanguage,
  isLanguageTag,
  uiLocaleFor,
  type UiLocale,
} from './config';
import { CATALOGUES } from './catalogues';
import { createTranslator, type Messages, type Translator } from './translate';

/**
 * The reader's language, resolved once per request.
 *
 * <h2>Order</h2>
 *   1. The signed-in account's saved preference (`GET /users/me/preferences`). It is what the reader chose,
 *      on purpose, and it follows them across devices — the same value decides the language of their email.
 *   2. The `nx_locale` cookie: a choice made on this device while signed out.
 *   3. `Accept-Language`: the browser's guess, which is right far more often than a hard-coded English.
 *
 * `cache()` makes this one API call per request no matter how many Server Components ask, and the call is
 * only made when a session cookie is present — an anonymous crawl of a public post costs nothing extra.
 * A failure of the preference read is not a failure of the page: it falls through to the cookie.
 */
export interface LocaleInfo {
  /** The tag the reader asked for, e.g. `hi-IN` or `ar`. Drives number/date formatting and direction. */
  requested: string;
  /** The catalogue rendered. `<html lang>` uses this — see `config.ts`. */
  ui: UiLocale;
  dir: 'ltr' | 'rtl';
}

export const getLocaleInfo = cache(async (): Promise<LocaleInfo> => {
  let requested: string | undefined;
  let jar: Awaited<ReturnType<typeof cookies>> | undefined;
  try {
    jar = await cookies();
  } catch {
    // Outside a request (a static render): nothing to read, English it is.
    jar = undefined;
  }
  if (jar?.get(ACCESS_COOKIE)?.value) {
    requested = await api<{ locale?: string }>('/api/v1/users/me/preferences')
      .then((prefs) => (isLanguageTag(prefs?.locale) ? prefs.locale : undefined))
      .catch(() => undefined);
  }
  if (!requested) {
    const cookie = jar?.get(LOCALE_COOKIE)?.value;
    requested = isLanguageTag(cookie) ? cookie : undefined;
  }
  if (!requested) {
    try {
      requested = fromAcceptLanguage((await headers()).get('accept-language'));
    } catch {
      requested = undefined;
    }
  }
  const tag = requested ?? 'en';
  return { requested: tag, ui: uiLocaleFor(tag), dir: directionFor(tag) };
});

export async function getMessages(): Promise<Messages> {
  return CATALOGUES[(await getLocaleInfo()).ui];
}

/** `t()` for Server Components, Server Actions and `generateMetadata`. */
export const getT = cache(async (): Promise<Translator> => {
  const { ui } = await getLocaleInfo();
  return createTranslator(ui, CATALOGUES[ui], CATALOGUES.en);
});

/** The tag for `Intl` formatters (`hi-IN`, `en-GB`), falling back to the catalogue's language. */
export async function getFormatLocale(): Promise<string> {
  const info = await getLocaleInfo();
  try {
    return Intl.getCanonicalLocales(info.requested)[0] ?? info.ui;
  } catch {
    return info.ui;
  }
}
