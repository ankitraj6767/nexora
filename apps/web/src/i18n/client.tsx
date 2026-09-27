'use client';

import { createContext, useContext, useMemo } from 'react';
import type { UiLocale } from './config';
import { createTranslator, type Messages, type Translator } from './translate';
import en from './messages/en.json';

/**
 * `t()` for Client Components.
 *
 * The root layout resolves the locale on the server and hands this provider the one catalogue it chose, so
 * the browser receives a single language's strings rather than every catalogue in the bundle, and the first
 * render on the client matches the server's HTML exactly (no hydration flip from English to Hindi).
 *
 * English is imported statically as the fallback. It is small, and it is what `createTranslator` falls back
 * to per key.
 */
interface I18nValue {
  locale: UiLocale;
  /** For `Intl` formatters: the tag the reader actually chose, e.g. `hi-IN`. */
  formatLocale: string;
  dir: 'ltr' | 'rtl';
  t: Translator;
}

const fallback = createTranslator('en', en, en);

const I18nContext = createContext<I18nValue>({
  locale: 'en',
  formatLocale: 'en',
  dir: 'ltr',
  t: fallback,
});

export function I18nProvider({
  locale,
  formatLocale,
  dir,
  messages,
  children,
}: {
  locale: UiLocale;
  formatLocale: string;
  dir: 'ltr' | 'rtl';
  messages: Messages;
  children: React.ReactNode;
}) {
  const value = useMemo(
    () => ({ locale, formatLocale, dir, t: createTranslator(locale, messages, en) }),
    [locale, formatLocale, dir, messages],
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useT(): Translator {
  return useContext(I18nContext).t;
}

export function useLocale(): I18nValue {
  return useContext(I18nContext);
}
