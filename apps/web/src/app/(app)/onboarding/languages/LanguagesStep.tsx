'use client';
import { useEffect, useRef, useState, useTransition } from 'react';
import type { Option } from '@/lib/locale-options';
import { useT } from '@/i18n/client';
import { normaliseContentLanguages, sameList } from '@/lib/content-languages';
import {
  saveLocalePreferences,
  mirrorOwnedLocale,
  type AccountPreferences,
} from '../../settings/preferences-actions';
import { ContentLanguagesField } from '../../settings/language/ContentLanguagesField';
import { ConfirmedGuideLink } from '../ConfirmedGuideLink';
import { recordOwnedLanguageStep } from '../onboarding-actions';
import { verifyCurrentStepUpScope } from '../../settings/security/step-up-actions';
import { useConnectivity } from '../../../_connectivity/ConnectivityProvider';

/**
 * The language step's form: the account language and timezone, saved through the same action as
 * Settings → Language (`PATCH /users/me/preferences`, only what changed), then on to the next step.
 *
 * <h2>The timezone starts from the device</h2>
 * Registration stores a default zone, which for many people is not theirs, and a wrong zone silently moves every
 * event reminder and quiet-hours window. So when the device's zone differs from the stored one it is preselected
 * here — visibly, in the select, where it can be changed — rather than only offered as a hint as in Settings.
 * Read after mount: during the server render `Intl` reports the *server's* zone.
 *
 * <h2>Languages you read</h2>
 * The content languages (V1073), in the same ordered picker as Settings. With none stored yet, the account
 * language's own language is preselected — in the list, where it can be removed — because somebody who chose Hindi
 * for the interface almost always reads Hindi posts. Nothing else is guessed.
 *
 * Unchanged values save nothing and simply continue, so pressing the primary button is never a wasted request.
 */
export function LanguagesStep({
  initial,
  userId,
  binding,
  languages,
  timezones,
  contentLanguages: contentOptions,
  displayLocale,
}: {
  initial: AccountPreferences;
  userId: string;
  binding: string;
  languages: Option[];
  timezones: Option[];
  contentLanguages: Option[];
  displayLocale: string;
}) {
  const t = useT();
  const { online } = useConnectivity();
  const [locale, setLocale] = useState(initial.locale);
  const [timezone, setTimezone] = useState(initial.timezone);
  const storedReading = initial.contentLanguages ?? [];
  const [reading, setReading] = useState<string[]>(
    storedReading.length > 0 ? storedReading : normaliseContentLanguages([initial.locale]),
  );
  const [acceptedPath, setAcceptedPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const locked = useRef(false);
  const retiredRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, [userId, binding]);
  const [retired, setRetired] = useState(false);
  const retire = () => {
    if (!mounted.current) return;
    retiredRef.current = true;
    setRetired(true);
    setError(t('settings.languagePage.saveUnconfirmed'));
  };

  useEffect(() => {
    try {
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (zone && zone !== initial.timezone && timezones.some((option) => option.value === zone)) {
        setTimezone(zone);
      }
    } catch {
      // No Intl zone support: keep the stored one.
    }
  }, [initial.timezone, timezones]);

  // A stored value this list does not offer (set by another client) stays selectable.
  const languageChoices = languages.some((option) => option.value === initial.locale)
    ? languages
    : [{ value: initial.locale, label: initial.locale }, ...languages];
  const timezoneChoices = timezones.some((option) => option.value === initial.timezone)
    ? timezones
    : [{ value: initial.timezone, label: initial.timezone }, ...timezones];

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    if (locked.current || retiredRef.current || !online) return;
    locked.current = true;
    const origin = window.location.href;
    const current = () => mounted.current && window.location.href === origin;
    setError(null);
    const changes = {
      ...(locale !== initial.locale ? { locale } : {}),
      ...(timezone !== initial.timezone ? { timezone } : {}),
      ...(!sameList(reading, storedReading) ? { contentLanguages: reading } : {}),
    };
    startTransition(async () => {
      try {
        const result = await saveLocalePreferences(userId, binding, initial, changes);
        if (!current()) return;
        if (!result.ok || !result.view) {
          if (result.code === 'LANGUAGE_REVIEW' || result.ok) retire();
          else setError(result.error ?? t('settings.languagePage.saveFailed'));
          return;
        }
        const recorded = await recordOwnedLanguageStep(userId, binding);
        if (!current()) return;
        if (!recorded.ok) {
          retire();
          return;
        }
        if (!(await verifyCurrentStepUpScope(userId, binding)).ok) {
          retire();
          return;
        }
        if (result.view.locale !== initial.locale) {
          const mirror = await mirrorOwnedLocale(userId, binding, result.view.locale);
          if (!current()) return;
          if (!mirror.ok) {
            retire();
            return;
          }
        }
        if (current()) setAcceptedPath(recorded.next);
      } catch {
        retire();
      } finally {
        locked.current = false;
      }
    });
  };

  if (acceptedPath)
    return (
      <ConfirmedGuideLink
        destination={acceptedPath}
        label={t('common.continue')}
        className="nx-btn-primary"
      />
    );
  return (
    <form onSubmit={save} className="nx-card space-y-16 p-16" noValidate>
      <div>
        <label htmlFor="onboarding-locale" className="nx-label">
          {t('common.language')}
        </label>
        <select
          id="onboarding-locale"
          className="nx-input"
          disabled={pending || retired}
          value={locale}
          onChange={(event) => setLocale(event.target.value)}
          aria-describedby="onboarding-locale-help"
        >
          {languageChoices.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <p id="onboarding-locale-help" className="mt-4 text-xs text-text-muted">
          {t('settings.languageHelp')}
        </p>
      </div>
      <div>
        <label htmlFor="onboarding-timezone" className="nx-label">
          {t('settings.languagePage.timezone')}
        </label>
        <select
          id="onboarding-timezone"
          className="nx-input"
          disabled={pending || retired}
          value={timezone}
          onChange={(event) => setTimezone(event.target.value)}
          aria-describedby="onboarding-timezone-help"
        >
          {timezoneChoices.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <p id="onboarding-timezone-help" className="mt-4 text-xs text-text-muted">
          {t('settings.languagePage.timezoneHelp')}
        </p>
      </div>
      <ContentLanguagesField
        value={reading}
        onChange={setReading}
        options={contentOptions}
        disabled={pending || retired}
        displayLocale={displayLocale}
        title={t('onboarding.contentLanguagesTitle')}
        help={t('onboarding.contentLanguagesHelp')}
      />
      <div aria-live="polite" className="text-sm">
        {error ? (
          <p role="alert" className="text-danger">
            {error}
          </p>
        ) : null}
      </div>
      {retired ? (
        <button type="button" className="nx-btn-secondary" onClick={() => window.location.reload()}>
          {t('common.retry')}
        </button>
      ) : null}
      <div className="flex flex-wrap items-center gap-8">
        <button
          type="submit"
          className="nx-btn-primary"
          disabled={pending || retired || !online}
          aria-describedby={online ? undefined : 'onboarding-language-offline'}
        >
          <span aria-live="polite">
            {pending ? t('common.saving') : t('onboarding.languageSave')}
          </span>
        </button>
        {online ? null : (
          <span id="onboarding-language-offline" className="text-xs text-text-muted">
            {t('connectivity.waiting')}
          </span>
        )}
      </div>
    </form>
  );
}
