'use client';

import { useActionState } from 'react';
import { ConfirmedGuideLink } from './ConfirmedGuideLink';
import { saveOnboardingProfile } from './onboarding-actions';
import type { ActionResult } from '../actions';
import type { OwnProfileDraft } from './profile-draft';
import { useT } from '@/i18n/client';

/**
 * The profile step of onboarding.
 *
 * Reuses the same `updateProfile` action the settings screen uses — there is one profile write path,
 * not an onboarding-specific copy that could drift. On success it advances to the people step. The
 * step is skippable: none of these fields is required to use the product, and forcing them is how an
 * onboarding funnel loses people.
 */
export function OnboardingProfileForm({ initial }: { initial: OwnProfileDraft }) {
  const t = useT();
  const [state, action, pending] = useActionState<ActionResult, FormData>(saveOnboardingProfile, {
    ok: false,
  });

  if (state.ok)
    return (
      <ConfirmedGuideLink
        destination="/onboarding/photo"
        label={t('common.continue')}
        className="nx-btn-primary"
      />
    );

  return (
    <form action={action} className="nx-card space-y-16 p-16" noValidate>
      <input type="hidden" name="handle" value={initial.handle} />
      <input type="hidden" name="expectedProfileUserId" value={initial.userId} />
      {(['bio', 'pronouns', 'locationText'] as const).map((field) => (
        <input key={field} type="hidden" name={`initial-${field}`} value={initial[field]} />
      ))}

      {state.error ? (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {state.error}
        </p>
      ) : null}

      <div>
        <label htmlFor="bio" className="nx-label">
          {t('onboarding.bio')}
        </label>
        <textarea
          id="bio"
          name="bio"
          defaultValue={initial.bio}
          rows={3}
          className="nx-input resize-y"
          placeholder={t('onboarding.bioPlaceholder')}
        />
      </div>

      <div className="grid gap-16 sm:grid-cols-2">
        <div>
          <label htmlFor="pronouns" className="nx-label">
            {t('onboarding.pronouns')}{' '}
            <span className="font-normal text-text-subtle">{t('accountData.optional')}</span>
          </label>
          <input
            id="pronouns"
            name="pronouns"
            defaultValue={initial.pronouns}
            className="nx-input"
            placeholder={t('onboarding.pronounsPlaceholder')}
          />
        </div>
        <div>
          <label htmlFor="locationText" className="nx-label">
            {t('onboarding.location')}{' '}
            <span className="font-normal text-text-subtle">{t('accountData.optional')}</span>
          </label>
          <input
            id="locationText"
            name="locationText"
            defaultValue={initial.locationText}
            className="nx-input"
            placeholder={t('onboarding.locationPlaceholder')}
          />
        </div>
      </div>

      <div className="flex items-center justify-between gap-8">
        <button
          type="submit"
          name="skipGuide"
          value="1"
          disabled={pending}
          className="nx-btn-ghost px-12"
        >
          {t('common.skip')}
        </button>
        <button type="submit" className="nx-btn-primary" disabled={pending}>
          {pending ? t('common.saving') : t('interests.saveAndContinue')}
        </button>
      </div>
    </form>
  );
}
