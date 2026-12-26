'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import type { Option } from '@/lib/locale-options';
import { sameList } from '@/lib/content-languages';
import { providerDisplayName } from '@/lib/translation';
import {
  saveLocalePreferences,
  mirrorOwnedLocale,
  type AccountPreferences,
} from '../preferences-actions';
import { useT } from '@/i18n/client';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';
import { ContentLanguagesField } from './ContentLanguagesField';

export function LanguageForm({
  initial,
  userId,
  binding,
  languages,
  timezones,
  contentLanguages: contentOptions,
  displayLocale,
  translationProvider = null,
}: {
  initial: AccountPreferences;
  userId: string;
  binding: string;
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
  const locked = useRef(false);
  const retiredRef = useRef(false);
  const mounted = useRef(false);
  // SSR renders a useful preview, but the controlled fields must not accept edits
  // until the current owner's client state is actually interactive. An input event
  // before hydration can otherwise be replaced by the initial server value.
  const scope = userId + ':' + binding;
  const [interactiveScope, setInteractiveScope] = useState<string | null>(null);
  const ready = interactiveScope === scope;
  useEffect(() => {
    mounted.current = true;
    setInteractiveScope(scope);
    return () => {
      mounted.current = false;
    };
  }, [scope]);
  const [retired, setRetired] = useState(false);
  const disabled = !ready || pending || retired;
  const retire = () => {
    if (!mounted.current) return;
    retiredRef.current = true;
    setRetired(true);
    setError(t('settings.languagePage.saveUnconfirmed'));
  };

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
    if (!ready || !mounted.current || locked.current || retiredRef.current || !dirty) return;
    locked.current = true;
    const origin = window.location.href;
    const current = () => mounted.current && window.location.href === origin;
    setError(null);
    setNotice(null);
    const changes = {
      ...(locale !== saved.locale ? { locale } : {}),
      ...(timezone !== saved.timezone ? { timezone } : {}),
      ...(readingChanged ? { contentLanguages: reading } : {}),
      ...(translateChanged ? { translateAutomatically: translate } : {}),
    };
    const originalLocale = saved.locale;
    startTransition(async () => {
      try {
        const result = await saveLocalePreferences(userId, binding, saved, changes);
        if (!current()) return;
        if (!result.ok || !result.view) {
          if (result.code === 'LANGUAGE_REVIEW' || result.ok) retire();
          else setError(result.error ?? t('settings.languagePage.saveFailed'));
          return;
        }
        if (!(await verifyCurrentStepUpScope(userId, binding)).ok) {
          retire();
          return;
        }
        if (!current()) return;
        const view = result.view;
        setSaved(view);
        setLocale(view.locale);
        setTimezone(view.timezone);
        setReading(view.contentLanguages ?? []);
        setTranslate(view.translateAutomatically ?? false);
        if (view.locale !== originalLocale) {
          const mirror = await mirrorOwnedLocale(userId, binding, view.locale);
          if (!current()) return;
          if (!mirror.ok) {
            retire();
            return;
          }
          window.location.reload();
          return;
        }
        setNotice(t('common.saved'));
      } catch {
        retire();
      } finally {
        locked.current = false;
      }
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
          disabled={disabled}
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
          disabled={disabled}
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
                disabled={disabled}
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
        disabled={disabled}
        displayLocale={displayLocale}
      />

      <div className="flex items-start gap-12">
        <input
          id="translate-automatically"
          type="checkbox"
          className="nx-focusable mt-2 size-20 shrink-0"
          checked={translate}
          onChange={(event) => setTranslate(event.target.checked)}
          disabled={disabled}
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

      {retired ? (
        <button type="button" className="nx-btn-secondary" onClick={() => window.location.reload()}>
          {t('common.retry')}
        </button>
      ) : null}
      <button type="submit" className="nx-btn-primary" disabled={disabled || !dirty}>
        <span aria-live="polite">{pending ? t('common.saving') : t('common.save')}</span>
      </button>
    </form>
  );
}
