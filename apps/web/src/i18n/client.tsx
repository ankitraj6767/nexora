'use client';

import { createContext, useContext, useMemo } from 'react';
import type { UiLocale } from './config';
import { createTranslator, type Messages, type Translator } from './translate';

/**
 * `t()` for Client Components.
 *
 * The root layout always supplies the complete catalogue for the resolved locale. Keep catalogue data out
 * of shared JavaScript so the browser only receives the chosen language through the rendered page.
 */
interface I18nValue {
  locale: UiLocale;
  /** For `Intl` formatters: the tag the reader actually chose, e.g. `hi-IN`. */
  formatLocale: string;
  dir: 'ltr' | 'rtl';
  t: Translator;
}

const I18nContext = createContext<I18nValue | null>(null);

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
    () => ({ locale, formatLocale, dir, t: createTranslator(locale, messages) }),
    [locale, formatLocale, dir, messages],
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useT(): Translator {
  return useLocale().t;
}

export function useLocale(): I18nValue {
  const value = useContext(I18nContext);
  if (!value) {
    throw new Error('Locale hooks must be used within I18nProvider.');
  }
  return value;
}
