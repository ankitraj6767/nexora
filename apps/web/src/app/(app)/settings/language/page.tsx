import Link from 'next/link';
import type { Metadata } from 'next';
import { getFormatLocale, getT } from '@/i18n/server';
import type { MessageKey, Translator } from '@/i18n/translate';
import { contentLanguageOptions } from '@/lib/content-languages';
import { getMetaConfig } from '@/lib/meta';
import { countryOptions, languageOptions, timezoneOptions } from '@/lib/locale-options';
import { readOwnedLocalePreferences, type AccountPreferences } from '../preferences-actions';
import { getViewer } from '@/lib/viewer';
import { currentPasskeyBinding } from '../security/passkey-session';
import { LanguageForm } from './LanguageForm';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('settings.language') };
}

const REGION: Record<string, MessageKey> = {
  EU_UK: 'settings.languagePage.region.EU_UK',
  IN: 'settings.languagePage.region.IN',
  US_STATE: 'settings.languagePage.region.US_STATE',
  ROW: 'settings.languagePage.region.ROW',
};

/** The region's name, or its raw code for one this list does not know. */
function regionLabel(t: Translator, region: string): string {
  const key = REGION[region];
  return key ? t(key) : region;
}

export default async function LanguageSettingsPage() {
  const t = await getT();
  const formatLocale = await getFormatLocale();
  const viewer = await getViewer().catch(() => null);
  const userId =
    viewer?.kind === 'signed-in' && viewer.me.isSelf === true ? viewer.me.userId : undefined;
  const binding = typeof userId === 'string' ? await currentPasskeyBinding(userId) : null;
  const metaPromise = getMetaConfig();
  const prefs: AccountPreferences | null =
    userId && binding ? await readOwnedLocalePreferences(userId, binding) : null;
  const meta = await metaPromise;
  const translationProvider = meta?.capabilities?.translation
    ? (meta.translationProvider ?? null)
    : null;

  const country = prefs?.countryCode
    ? (countryOptions().find((option) => option.value === prefs?.countryCode)?.label ??
      prefs.countryCode)
    : null;

  return (
    <div className="space-y-24">
      <div>
        <Link
          href="/settings"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>
          {t('settings.back')}
        </Link>
        <h1 className="mt-4 text-xl">{t('settings.language')}</h1>
      </div>

      {!prefs || !userId || !binding ? (
        <div role="alert" className="nx-card p-24">
          <p className="text-sm text-text">{t('settings.languagePage.loadError')}</p>
          <Link href="/settings/language" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : (
        <>
          <LanguageForm
            key={userId + ':' + binding}
            userId={userId}
            binding={binding}
            initial={prefs}
            languages={languageOptions()}
            timezones={timezoneOptions()}
            contentLanguages={contentLanguageOptions(formatLocale)}
            displayLocale={formatLocale}
            translationProvider={translationProvider}
          />

          <section aria-labelledby="region-heading" className="nx-card p-16">
            <h2 id="region-heading" className="text-base font-semibold">
              {t('settings.languagePage.regionTitle')}
            </h2>
            <dl className="mt-8 grid grid-cols-[auto_1fr] gap-x-16 gap-y-4 text-sm">
              <dt className="text-text-muted">{t('settings.languagePage.country')}</dt>
              <dd className="text-text">{country ?? t('settings.languagePage.notProvided')}</dd>
              <dt className="text-text-muted">{t('settings.languagePage.privacyRegion')}</dt>
              <dd className="text-text">{regionLabel(t, prefs.region)}</dd>
            </dl>
            <p className="mt-8 text-xs text-text-muted">{t('settings.languagePage.regionHelp')}</p>
          </section>
        </>
      )}
    </div>
  );
}
