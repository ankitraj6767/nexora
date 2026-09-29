'use client';

import { createContext, useContext } from 'react';

/**
 * What "See translation" needs to know about this deployment and this reader, provided once by the signed-in
 * shell. The default is off, so any surface outside it — the anonymous public shell, a test render — offers no
 * translation control at all rather than one that could only fail.
 */
export interface TranslationSettings {
  /** `capabilities.translation`. */
  enabled: boolean;
  /** `translationProvider`, for the attribution. */
  provider: string | null;
  /** The reader's languages as primary subtags: content languages, else the app language. */
  reading: string[];
  /** The reader turned on "Translate posts automatically". */
  automatic: boolean;
}

export const TRANSLATION_OFF: TranslationSettings = {
  enabled: false,
  provider: null,
  reading: [],
  automatic: false,
};

const TranslationSettingsContext = createContext<TranslationSettings>(TRANSLATION_OFF);

export function TranslationSettingsProvider({
  settings,
  children,
}: {
  settings: TranslationSettings;
  children: React.ReactNode;
}) {
  return (
    <TranslationSettingsContext.Provider value={settings}>
      {children}
    </TranslationSettingsContext.Provider>
  );
}

export function useTranslationSettings(): TranslationSettings {
  return useContext(TranslationSettingsContext);
}
