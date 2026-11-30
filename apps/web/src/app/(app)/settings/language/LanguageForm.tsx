'use client';

import { useEffect, useState, useTransition } from 'react';
import type { Option } from '@/lib/locale-options';
import { sameList } from '@/lib/content-languages';
import { providerDisplayName } from '@/lib/translation';
import { saveLocalePreferences, type AccountPreferences } from '../preferences-actions';
import { useT } from '@/i18n/client';
import { ContentLanguagesField } from './ContentLanguagesField';

export function LanguageForm({
  initial,
  languages,
  timezones,
  contentLanguages: contentOptions,
  displayLocale,
  translationProvider = null,
}: {
  initial: AccountPreferences;
  languages: Option[];
  timezones: Option[];
  /** The closed list the server accepts, labelled for this reader. */
  contentLanguages: Option[];
  displayLocale: string;
  /**
   * The provider's name when the server can translate (`capabilities.translation`), else null — in which case the
   * help text says translation is not set up here rather than implying it works.
   */
  translationProvider?: string | null;
}) {
  const t = useT();
  const [locale, setLocale] = useState(initial.locale);
  const [timezone, setTimezone] = useState(initial.timezone);
  const [reading, setReading] = useState<string[]>(initial.contentLanguages ?? []);
  const [translate, setTranslate] = useState(initial.translateAutomatically ?? false);
  const [saved, setSaved] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  // The stored value may be a tag this list does not offer (set by another client). It is kept selectable
  // rather than silently replaced by the first option.
  const languageChoices = languages.some((option) => option.value === initial.locale)
    ? languages
    : [{ value: initial.locale, label: initial.locale }, ...languages];

  const timezoneChoices = timezones.some((option) => option.value === initial.timezone)
    ? timezones
    : [{ value: initial.timezone, label: initial.timezone }, ...timezones];

  // Read after mount: during the server render `Intl` reports the *server's* zone, and rendering that would
  // both mismatch on hydration and suggest the wrong place.
  const [browserZone, setBrowserZone] = useState<string | undefined>(undefined);
  useEffect(() => {
    try {
      setBrowserZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
    } catch {
      setBrowserZone(undefined);
    }
  }, []);

  const readingChanged = !sameList(reading, saved.contentLanguages ?? []);
  const translateChanged = translate !== (saved.translateAutomatically ?? false);
  const dirty =
    locale !== saved.locale || timezone !== saved.timezone || readingChanged || translateChanged;

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await saveLocalePreferences({
        ...(locale !== saved.locale ? { locale } : {}),
        ...(timezone !== saved.timezone ? { timezone } : {}),
        ...(readingChanged ? { contentLanguages: reading } : {}),
        ...(translateChanged ? { translateAutomatically: translate } : {}),
      });
      if (!result.ok) {
        setError(result.error ?? t('settings.languagePage.saveFailed'));
        return;
      }
      if (result.view) {
        if (result.view.locale !== saved.locale) {
          // The acknowledgement can arrive while the existing root still uses the old catalogue.
          // Read the saved account preference on a fresh document request, including HTML lang/dir.
          window.location.reload();
          return;
        }
        setSaved(result.view);
        setLocale(result.view.locale);
        setTimezone(result.view.timezone);
        setReading(result.view.contentLanguages ?? []);
        setTranslate(result.view.translateAutomatically ?? false);
      }
      setNotice(t('common.saved'));
    });
  };

  return (
    <form onSubmit={save} className="nx-card space-y-16 p-16" noValidate>
      <div>
        <label htmlFor="locale" className="nx-label">
          {t('common.language')}
        </label>
        <select
          id="locale"
          className="nx-input"
          value={locale}
          onChange={(event) => setLocale(event.target.value)}
          aria-describedby="locale-help"
        >
          {languageChoices.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <p id="locale-help" className="mt-4 text-xs text-text-muted">
          {t('settings.languageHelp')}
        </p>
      </div>

      <div>
        <label htmlFor="timezone" className="nx-label">
          {t('settings.languagePage.timezone')}
        </label>
        <select
          id="timezone"
          className="nx-input"
          value={timezone}
          onChange={(event) => setTimezone(event.target.value)}
          aria-describedby="timezone-help"
        >
          {timezoneChoices.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <p id="timezone-help" className="mt-4 text-xs text-text-muted">
          {t('settings.languagePage.timezoneHelp')}
          {browserZone && browserZone !== timezone ? (
            <>
              {' '}
              {t('settings.languagePage.deviceZone', { zone: browserZone.replace(/_/g, ' ') })}{' '}
              <button
                type="button"
                className="nx-focusable rounded-sm text-accent-text hover:underline"
                onClick={() => setTimezone(browserZone)}
              >
                {t('settings.languagePage.useThat')}
              </button>
            </>
          ) : null}
        </p>
      </div>

      <ContentLanguagesField
        value={reading}
        onChange={setReading}
        options={contentOptions}
        disabled={pending}
        displayLocale={displayLocale}
      />

      <div className="flex items-start gap-12">
        <input
          id="translate-automatically"
          type="checkbox"
          className="nx-focusable mt-2 size-20 shrink-0"
          checked={translate}
          onChange={(event) => setTranslate(event.target.checked)}
          disabled={pending}
          aria-describedby="translate-automatically-help"
        />
        <div>
          <label htmlFor="translate-automatically" className="text-sm font-medium text-text">
            {t('settings.languagePage.content.translate')}
          </label>
          <p id="translate-automatically-help" className="mt-2 text-xs text-text-muted">
            {translationProvider
              ? t('settings.languagePage.content.translateHelpAvailable', {
                  provider: providerDisplayName(translationProvider),
                })
              : t('settings.languagePage.content.translateHelp')}
          </p>
        </div>
      </div>

      <div aria-live="polite" className="text-sm">
        {error ? (
          <p role="alert" className="text-danger">
            {error}
          </p>
        ) : notice ? (
          <p className="text-text-muted">{notice}</p>
        ) : null}
      </div>

      <button type="submit" className="nx-btn-primary" disabled={pending || !dirty}>
        <span aria-live="polite">{pending ? t('common.saving') : t('common.save')}</span>
      </button>
    </form>
  );
}
