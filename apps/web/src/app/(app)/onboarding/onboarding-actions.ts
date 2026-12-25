'use server';

import { redirect } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { queueAnalyticsEvent } from '@/lib/analytics/pending';
import { getT } from '@/i18n/server';
import {
  type GuideStep,
  type OnboardingView,
  WEB_ONBOARDING,
  validOnboarding,
} from '@/lib/onboarding';
import type { ProfileView } from '@/lib/types';
import { ownProfileDraft, editableGuideProfileFields } from './profile-draft';
import { updateProfile } from '../settings/settings-actions';
import type { ActionResult } from '../actions';

type GuideResult = { ok: true; next: string } | { ok: false; error: string };

/** Record only explicit user actions; never call from a GET render or prefetch. */
export async function recordGuideStep(step: GuideStep, skipped: boolean): Promise<GuideResult> {
  const index = WEB_ONBOARDING.findIndex((entry) => entry.key === step);
  const t = await getT();
  const entry = WEB_ONBOARDING[index];
  if (!entry || typeof skipped !== 'boolean') return { ok: false, error: t('common.genericError') };
  const next = WEB_ONBOARDING[index + 1]?.href ?? '/onboarding/done';
  try {
    // A photo step is completed only if a real persisted avatar exists. Continuing without
    // uploading is the same optional decision as skipping. The profile and preference actions
    // already require their own durable write receipts before calling this function.
    let skip = skipped;
    if (step === 'photo' && !skipped) {
      try {
        const profile = await api<ProfileView>('/api/v1/users/me');
        if (!profile || typeof profile.userId !== 'string')
          return { ok: false, error: t('common.genericError') };
        skip = !profile.avatar;
      } catch {
        return { ok: false, error: t('common.genericError') };
      }
    }
    for (const number of entry.steps) {
      const view = await api<OnboardingView>(`/api/v1/users/me/onboarding/steps/${number}`, {
        method: 'POST',
        body: { skipped: skip },
        expectedStatus: 200,
      });
      if (
        !validOnboarding(view) ||
        (view.state !== 'COMPLETED' &&
          !view.completedSteps.includes(number) &&
          (!skip || !view.skippedSteps.includes(number)))
      ) {
        return { ok: false, error: t('common.genericError') };
      }
    }
    return { ok: true, next };
  } catch (caught) {
    // The new guide API is additive. Existing older servers can still offer the local
    // wizard, but no completion analytics or fabricated durable receipt comes from a 404.
    if (caught instanceof ApiError && caught.status === 404) return { ok: true, next };
    return { ok: false, error: t('common.genericError') };
  }
}

export async function advanceGuide(
  step: GuideStep,
  skipped: boolean,
  leave: boolean,
  _previous: { error?: string },
): Promise<{ error?: string }> {
  const result = await recordGuideStep(step, skipped);
  if (!result.ok) return { error: result.error };
  redirect(step === 'welcome' && skipped && leave === true ? '/feed' : result.next);
}

export async function finishGuide(_previous: { error?: string }): Promise<{ error?: string }> {
  const t = await getT();
  try {
    const view = await api<OnboardingView>('/api/v1/users/me/onboarding/complete', {
      method: 'POST',
      expectedStatus: 200,
    });
    if (!validOnboarding(view) || view.state !== 'COMPLETED')
      return { error: t('common.genericError') };
    if (view.newlyCompleted) await queueAnalyticsEvent('onboarding_completed', {});
  } catch (caught) {
    if (!(caught instanceof ApiError && caught.status === 404))
      return { error: t('common.genericError') };
  }
  redirect('/feed');
}

export async function saveOnboardingProfile(
  previous: ActionResult,
  data: FormData,
): Promise<ActionResult> {
  const skipped = data.get('skipGuide') === '1';
  if (!skipped) {
    const t = await getT();
    // Bind a resumed form to its actual active account before writing any profile field.
    const current = ownProfileDraft(
      await api<ProfileView>('/api/v1/users/me', { expectedStatus: 200 }).catch(() => null),
    );
    if (!current?.userId || data.get('expectedProfileUserId') !== current.userId)
      return { ok: false, error: t('common.genericError') };
    const patch = new FormData();
    patch.set('handle', current.handle);
    let changed = false;
    for (const field of editableGuideProfileFields) {
      const value = data.get(field);
      const initial = data.get(`initial-${field}`);
      if (typeof value !== 'string' || typeof initial !== 'string')
        return { ok: false, error: t('common.genericError') };
      // The initial rendered value is only used to omit untouched fields. If another client
      // changed a field meanwhile, an untouched form must not write the old value back.
      if (value.trim() === initial.trim()) continue;
      patch.set(field, value);
      changed = true;
    }
    if (changed) {
      const saved = await updateProfile(previous, patch);
      if (!saved.ok) return saved;
    }
  }
  const recorded = await recordGuideStep('profile', skipped);
  return recorded.ok ? { ok: true } : { ok: false, error: recorded.error };
}
