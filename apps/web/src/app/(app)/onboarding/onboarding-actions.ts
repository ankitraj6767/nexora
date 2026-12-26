'use server';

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
import { updateOnboardingProfile } from '../settings/settings-actions';
import { verifyCurrentStepUpScope } from '../settings/security/step-up-actions';
import { currentPasskeyBinding } from '../settings/security/passkey-session';
import type { ActionResult } from '../actions';

export type GuideResult = { ok: true; next: string } | { ok: false; error: string };

/** Record only explicit user actions; never call from a GET render or prefetch. */
export async function recordGuideStep(step: GuideStep, skipped: boolean): Promise<GuideResult> {
  // Privacy progression requires the rendered owner/session scope, including legacy skip forms.
  if (step === 'interests')
    return { ok: false, error: (await getT())('interests.saveUnconfirmed') };
  if (step === 'privacy')
    return { ok: false, error: (await getT())('privacySettings.saveUnconfirmed') };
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

/** Privacy's own recorded step is never inferred from a 404 or a generic success. */
export async function recordOwnedPrivacyStep(
  userId: string,
  binding: string,
  skipped: boolean,
): Promise<GuideResult> {
  const uncertain = async () => ({
    ok: false as const,
    error: (await getT())('privacySettings.saveUnconfirmed'),
  });
  if (typeof skipped !== 'boolean' || !(await verifyCurrentStepUpScope(userId, binding)).ok)
    return uncertain();
  try {
    let complete = false;
    const view = await api<OnboardingView>('/api/v1/users/me/onboarding/steps/14', {
      method: 'POST',
      body: { skipped },
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
      onHeaders: (headers) => {
        complete =
          !headers.has('content-range') &&
          headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
      },
    });
    if (!complete || !validOnboarding(view)) return await uncertain();
    // A native account already finished the guide; do not claim a new step for it.
    if (view.state === 'COMPLETED') return { ok: true, next: '/feed' };
    if (view.completedSteps.includes(14) || (skipped && view.skippedSteps.includes(14)))
      return { ok: true, next: '/onboarding/notifications' };
    return await uncertain();
  } catch {
    return uncertain();
  }
}

export async function recordOwnedLanguageStep(
  userId: string,
  binding: string,
): Promise<GuideResult> {
  const uncertain = async () => ({
    ok: false as const,
    error: (await getT())('settings.languagePage.saveUnconfirmed'),
  });
  if (!(await verifyCurrentStepUpScope(userId, binding)).ok) return uncertain();
  try {
    let complete = false;
    const view = await api<OnboardingView>('/api/v1/users/me/onboarding/steps/9', {
      method: 'POST',
      body: { skipped: false },
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
      onHeaders: (headers) => {
        const media = headers.get('content-type');
        complete =
          !headers.has('content-range') &&
          media !== null &&
          !media.includes(',') &&
          media.split(';', 1)[0]?.trim().toLowerCase() === 'application/json';
      },
    });
    if (!complete || !validOnboarding(view)) return await uncertain();
    if (view.state === 'COMPLETED') return { ok: true, next: '/feed' };
    if (view.completedSteps.includes(9)) return { ok: true, next: '/onboarding/profile' };
    return await uncertain();
  } catch {
    return uncertain();
  }
}

export async function recordOwnedInterestStep(
  userId: string,
  binding: string,
  skipped: boolean,
): Promise<GuideResult> {
  const uncertain = async () => ({
    ok: false as const,
    error: (await getT())('interests.saveUnconfirmed'),
  });
  if (typeof skipped !== 'boolean' || !(await verifyCurrentStepUpScope(userId, binding)).ok)
    return uncertain();
  try {
    let complete = false;
    const view = await api<OnboardingView>('/api/v1/users/me/onboarding/steps/8', {
      method: 'POST',
      body: { skipped },
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
      boundedJsonBytes: 65536,
      onHeaders(headers) {
        complete =
          !headers.has('content-range') &&
          headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
      },
    });
    if (
      !complete ||
      !validOnboarding(view) ||
      !(await verifyCurrentStepUpScope(userId, binding)).ok
    )
      return await uncertain();
    if (view.state === 'COMPLETED') return { ok: true, next: '/feed' };
    if (view.completedSteps.includes(8) || (skipped && view.skippedSteps.includes(8)))
      return { ok: true, next: '/onboarding/people' };
    return await uncertain();
  } catch {
    return uncertain();
  }
}

export async function advanceGuide(
  step: GuideStep,
  skipped: boolean,
  leave: boolean,
  _previous: GuideResult | null,
): Promise<GuideResult> {
  const result = await recordGuideStep(step, skipped);
  if (!result.ok) return result;
  return {
    ok: true,
    next: step === 'welcome' && skipped && leave === true ? '/feed' : result.next,
  };
}

export async function finishGuide(_previous: GuideResult | null): Promise<GuideResult> {
  const t = await getT();
  try {
    const view = await api<OnboardingView>('/api/v1/users/me/onboarding/complete', {
      method: 'POST',
      expectedStatus: 200,
    });
    if (!validOnboarding(view) || view.state !== 'COMPLETED')
      return { ok: false, error: t('common.genericError') };
    if (view.newlyCompleted) await queueAnalyticsEvent('onboarding_completed', {});
  } catch (caught) {
    if (!(caught instanceof ApiError && caught.status === 404))
      return { ok: false, error: t('common.genericError') };
  }
  return { ok: true, next: '/feed' };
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
    const binding = await currentPasskeyBinding(current.userId);
    if (!binding) return { ok: false, error: t('common.genericError') };
    const patch = new FormData();
    patch.set('expectedProfileUserId', current.userId);
    patch.set('expectedProfileBinding', binding);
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
      const saved = await updateOnboardingProfile(previous, patch);
      if (!saved.ok) return saved;
    }
  }
  const recorded = await recordGuideStep('profile', skipped);
  return recorded.ok ? { ok: true } : { ok: false, error: recorded.error };
}
