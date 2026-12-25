'use client';

import { useEffect, useRef, useState } from 'react';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { recordOwnedPrivacyStep } from '../onboarding-actions';
import { verifyCurrentStepUpScope } from '../../settings/security/step-up-actions';
import { applyOnboardingPrivacyPreset } from '../../settings/settings-actions';

/**
 * Three privacy starting points, each a small set of real `PrivacySetting` keys and values.
 *
 * "Keep my current settings" sends nothing. The others send only the keys whose value differs from the
 * account's current one (`current`), for the reason given on the page.
 */
type PresetKey = 'open' | 'friends' | 'private' | 'keep';

const PRESETS: Record<Exclude<PresetKey, 'keep'>, Record<string, string | boolean>> = {
  open: {
    'privacy.profile.visibility': 'EVERYONE',
    'privacy.profile.searchability': 'EVERYONE',
    'privacy.profile.suggest_to_others': true,
    'privacy.content.default_post_audience': 'PUBLIC',
  },
  friends: {
    'privacy.profile.visibility': 'EVERYONE',
    'privacy.profile.searchability': 'EVERYONE',
    'privacy.profile.bio_visibility': 'FRIENDS',
    'privacy.profile.location_visibility': 'FRIENDS',
    'privacy.profile.work_education_visibility': 'FRIENDS',
    'privacy.content.default_post_audience': 'FRIENDS',
  },
  private: {
    'privacy.profile.visibility': 'FRIENDS',
    'privacy.profile.searchability': 'FRIENDS',
    'privacy.profile.suggest_to_others': false,
    'privacy.graph.follow_approval_required': true,
    'privacy.content.default_post_audience': 'FRIENDS',
  },
};

const OPTIONS: { key: PresetKey; label: MessageKey; description?: MessageKey }[] = [
  { key: 'open', label: 'onboarding.privacyOpen', description: 'onboarding.privacyOpenDesc' },
  {
    key: 'friends',
    label: 'onboarding.privacyFriends',
    description: 'onboarding.privacyFriendsDesc',
  },
  {
    key: 'private',
    label: 'onboarding.privacyPrivate',
    description: 'onboarding.privacyPrivateDesc',
  },
  { key: 'keep', label: 'onboarding.privacyKeep' },
];

export function PrivacyPresetForm({
  current,
  userId,
  binding,
}: {
  current: Record<string, string> | null;
  userId: string;
  binding: string;
}) {
  const t = useT();
  const [choice, setChoice] = useState<PresetKey>('keep');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const retired = useRef(false);
  const submission = useRef<{ href: string } | null>(null);

  useEffect(
    () => () => {
      submission.current = null;
    },
    [],
  );

  const submit = async (skipped: boolean) => {
    if (submission.current || retired.current || (!current && !skipped)) return;
    setError(null);
    const selected = Object.entries(skipped || choice === 'keep' ? {} : PRESETS[choice]);
    // A partial catalogue is not proof that a missing setting changed. Keep/skip remains
    // explicit, but never turn an unknown current value into an override.
    if (selected.some(([key]) => typeof current?.[key] !== 'string')) {
      retired.current = true;
      setUnconfirmed(true);
      setError(t('privacySettings.loadError'));
      return;
    }
    const changes = Object.fromEntries(
      selected.filter(([key, value]) => current?.[key] !== String(value)),
    );
    const request = { href: window.location.href };
    submission.current = request;
    setPending(true);
    const isCurrent = () => submission.current === request && window.location.href === request.href;
    const uncertain = () => {
      retired.current = true;
      setUnconfirmed(true);
      setError(t('privacySettings.saveUnconfirmed'));
    };
    let accepted = false;
    try {
      if (Object.keys(changes).length > 0) {
        const result = await applyOnboardingPrivacyPreset(userId, binding, changes);
        if (!isCurrent()) return;
        if (!result.ok) {
          if (result.code === 'PRIVACY_SAVE_UNCONFIRMED') uncertain();
          else setError(result.error ?? t('common.genericError'));
          return;
        }
      }
      // The server checks the current owner before recording this explicit keep/preset/skip decision.
      const recorded = await recordOwnedPrivacyStep(userId, binding, skipped);
      if (!isCurrent()) return;
      if (!recorded.ok || !['/onboarding/notifications', '/feed'].includes(recorded.next)) {
        uncertain();
        return;
      }
      const own = await verifyCurrentStepUpScope(userId, binding);
      if (!isCurrent()) return;
      if (!own.ok) {
        uncertain();
        return;
      }
      accepted = true;
      window.location.assign(recorded.next);
    } catch {
      if (isCurrent()) uncertain();
    } finally {
      if (!accepted && submission.current === request) {
        submission.current = null;
        setPending(false);
      }
    }
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit(false);
      }}
      className="nx-card space-y-16 p-16"
    >
      {current ? (
        <fieldset className="space-y-8" disabled={pending || unconfirmed}>
          <legend className="sr-only">{t('onboarding.privacyTitle')}</legend>
          {OPTIONS.map((option) => (
            <label
              key={option.key}
              className="flex cursor-pointer items-start gap-12 rounded-md border border-border p-12 hover:bg-surface-hover"
            >
              <input
                type="radio"
                name="privacy-preset"
                value={option.key}
                checked={choice === option.key}
                onChange={() => setChoice(option.key)}
                className="nx-focusable mt-2 h-16 w-16 accent-accent"
              />
              <span>
                <span className="block text-sm font-medium text-text">{t(option.label)}</span>
                {option.description ? (
                  <span className="block text-xs text-text-muted">{t(option.description)}</span>
                ) : null}
              </span>
            </label>
          ))}
        </fieldset>
      ) : null}
      <div aria-live="polite">
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
      </div>
      <div className="flex justify-end">
        {current ? (
          <button type="submit" className="nx-btn-primary" disabled={pending || unconfirmed}>
            <span aria-live="polite">{pending ? t('common.saving') : t('common.continue')}</span>
          </button>
        ) : null}
        <button
          type="button"
          className="nx-btn-ghost px-12"
          disabled={pending || unconfirmed}
          onClick={() => void submit(true)}
        >
          {t('common.skipForNow')}
        </button>
        {unconfirmed ? (
          <a href="/onboarding/privacy" className="nx-btn-secondary">
            {t('common.retry')}
          </a>
        ) : null}
      </div>
    </form>
  );
}
