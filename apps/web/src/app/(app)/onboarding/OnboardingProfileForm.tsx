'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { ConfirmedGuideLink } from './ConfirmedGuideLink';
import {
  saveOnboardingProfile,
  type GuideOwner,
  type GuideProfileResult,
} from './onboarding-actions';
import { verifyCurrentStepUpScope } from '../settings/security/step-up-actions';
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
export function OnboardingProfileForm({
  initial,
  owner,
}: {
  initial: OwnProfileDraft;
  owner: GuideOwner;
}) {
  const t = useT();
  const [state, setState] = useState<GuideProfileResult>({ ok: false });
  const [accepted, setAccepted] = useState<string | null>(null);
  const [retired, setRetired] = useState(false);
  const [pending, startTransition] = useTransition();
  const lock = useRef(false),
    retiredRef = useRef(false),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, [owner.userId, owner.binding]);
  function retire() {
    retiredRef.current = true;
    if (mounted.current) {
      setRetired(true);
      setState({ ok: false, error: t('onboarding.guideUnconfirmed'), code: 'GUIDE_REVIEW' });
    }
  }
  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current || retiredRef.current || accepted) return;
    lock.current = true;
    const form = new FormData(event.currentTarget);
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    if (submitter?.getAttribute('name') === 'skipGuide') form.set('skipGuide', '1');
    const pathname = window.location.pathname;
    const current = () => mounted.current && window.location.pathname === pathname;
    startTransition(async () => {
      try {
        const result = await saveOnboardingProfile({ ok: false }, form);
        if (!current()) return;
        if (!result.ok || !result.next) {
          if (
            result.code === 'GUIDE_REVIEW' ||
            result.code === 'PROFILE_SAVE_UNCONFIRMED' ||
            result.ok
          )
            retire();
          else setState(result);
          return;
        }
        if (!(await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok) {
          retire();
          return;
        }
        if (current()) {
          retiredRef.current = true;
          setAccepted(result.next);
        }
      } catch {
        if (current()) retire();
      } finally {
        lock.current = false;
      }
    });
  }
  if (accepted)
    return (
      <ConfirmedGuideLink
        destination={accepted}
        label={t('common.continue')}
        className="nx-btn-primary"
      />
    );

  if (retired)
    return (
      <div className="nx-card p-24">
        <p role="alert">{state.error ?? t('onboarding.guideUnconfirmed')}</p>
        <a href="/onboarding/profile" className="nx-btn-secondary">
          {t('onboarding.reviewGuide')}
        </a>
      </div>
    );

  return (
    <form method="post" onSubmit={submit} className="nx-card space-y-16 p-16" noValidate>
      <input type="hidden" name="handle" value={initial.handle} />
      <input type="hidden" name="expectedProfileUserId" value={owner.userId} />
      <input type="hidden" name="expectedProfileBinding" value={owner.binding} />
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
          disabled={pending || retired}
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
            disabled={pending || retired}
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
            disabled={pending || retired}
            defaultValue={initial.locationText}
            className="nx-input"
            placeholder={t('onboarding.locationPlaceholder')}
          />
        </div>
      </div>

      {retired ? (
        <a href="/onboarding/profile" className="nx-btn-secondary">
          {t('onboarding.reviewGuide')}
        </a>
      ) : null}
      <div className="flex items-center justify-between gap-8">
        <button
          type="submit"
          name="skipGuide"
          value="1"
          disabled={pending || retired}
          className="nx-btn-ghost px-12"
        >
          {t('common.skip')}
        </button>
        <button type="submit" className="nx-btn-primary" disabled={pending || retired}>
          {pending ? t('common.saving') : t('interests.saveAndContinue')}
        </button>
      </div>
    </form>
  );
}
