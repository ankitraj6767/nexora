// Server-only: called from the signed-in shell (a Server Component). Deliberately not 'use server', which would
// make it a callable action.
import { api } from '@/lib/api';
import { getMetaConfig } from '@/lib/meta';
import { readingLanguages } from '@/lib/translation';
import type { AccountPreferences } from '../(app)/settings/preferences-actions';
import { TRANSLATION_OFF, type TranslationSettings } from './TranslationSettings';

/**
 * The signed-in reader's translation settings, for `TranslationSettingsProvider`.
 *
 * The capability is read first (cached, anonymous): with no provider configured the reader's preferences are never
 * fetched and every control stays off. A failure anywhere is also "off" — a missing button, never a broken one.
 */
export async function loadTranslationSettings(): Promise<TranslationSettings> {
  const meta = await getMetaConfig();
  if (!meta?.capabilities?.translation) {
    return TRANSLATION_OFF;
  }
  const prefs = await api<AccountPreferences>('/api/v1/users/me/preferences').catch(() => null);
  if (!prefs) {
    return TRANSLATION_OFF;
  }
  return {
    enabled: true,
    provider: meta.translationProvider ?? null,
    reading: readingLanguages(prefs.contentLanguages, prefs.locale),
    automatic: prefs.translateAutomatically ?? false,
  };
}
