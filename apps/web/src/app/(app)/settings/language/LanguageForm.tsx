'use client';

import { useEffect, useState, useTransition } from 'react';
import type { Option } from '@/lib/locale-options';
import { saveLocalePreferences, type AccountPreferences } from '../preferences-actions';
import { useT } from '@/i18n/client';

export function LanguageForm({
  initial,
  languages,
  timezones,
}: {
  initial: AccountPreferences;
  languages: Option[];
  timezones: Option[];
}) {
  const t = useT();
  const [locale, setLocale] = useState(initial.locale);
  const [timezone, setTimezone] = useState(initial.timezone);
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

  const dirty = locale !== saved.locale || timezone !== saved.timezone;

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await saveLocalePreferences({
        ...(locale !== saved.locale ? { locale } : {}),
        ...(timezone !== saved.timezone ? { timezone } : {}),
      });
      if (!result.ok) {
        setError(result.error ?? t('settings.languagePage.saveFailed'));
        return;
      }
      if (result.view) {
        setSaved(result.view);
        setLocale(result.view.locale);
        setTimezone(result.view.timezone);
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
