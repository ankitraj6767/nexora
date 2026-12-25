'use client';

import { useEffect, useRef, useState } from 'react';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { recordGuideStep } from '../onboarding-actions';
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

export function PrivacyPresetForm({ current }: { current: Record<string, string> }) {
  const t = useT();
  const [choice, setChoice] = useState<PresetKey>('keep');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const submission = useRef<{ href: string } | null>(null);

  useEffect(
    () => () => {
      submission.current = null;
    },
    [],
  );

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submission.current) return;
    setError(null);
    // Only what moves. The server returns booleans as strings in this read, so compare as strings.
    const changes = Object.fromEntries(
      Object.entries(choice === 'keep' ? {} : PRESETS[choice]).filter(
        ([key, value]) => current[key] !== String(value),
      ),
    );
    const request = { href: window.location.href };
    submission.current = request;
    setPending(true);
    const isCurrent = () => submission.current === request && window.location.href === request.href;
    let accepted = false;
    try {
      const result =
        choice === 'keep' ? { ok: true as const } : await applyOnboardingPrivacyPreset(changes);
      if (!isCurrent()) return;
      if (result.ok === true) {
        const recorded = await recordGuideStep('privacy', false);
        if (!isCurrent()) return;
        if (!recorded.ok) {
          setError(recorded.error);
          return;
        }
        // Do not tie the post-save navigation to the transition that carried the mutation.
        accepted = true;
        window.location.assign('/onboarding/notifications');
      } else {
        setError(result.error ?? t('common.genericError'));
      }
    } catch {
      if (isCurrent()) setError(t('common.genericError'));
    } finally {
      if (!accepted && submission.current === request) {
        submission.current = null;
        setPending(false);
      }
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="nx-card space-y-16 p-16">
      <fieldset className="space-y-8" disabled={pending}>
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
      <div aria-live="polite">
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
      </div>
      <div className="flex justify-end">
        <button type="submit" className="nx-btn-primary" disabled={pending}>
          <span aria-live="polite">{pending ? t('common.saving') : t('common.continue')}</span>
        </button>
      </div>
    </form>
  );
}
