'use server';

import { api } from '@/lib/api';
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
import type { ActionResult } from '../actions';

export type GuideResult =
  | { ok: true; next: string; newlyCompleted?: boolean }
  | { ok: false; error: string };

export type GuideOwner = { userId: string; binding: string };
export type GuideProfileResult = ActionResult & { next?: string };
function wholeJson(headers: Headers): boolean {
  return (
    !headers.has('content-range') &&
    headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json'
  );
}
function canonicalReceipt(value: unknown): value is OnboardingView {
  if (
    !validOnboarding(value) ||
    value.state === 'NOT_STARTED' ||
    (value.currentStep !== 1 && (value.currentStep < 4 || value.currentStep > 15))
  )
    return false;
  const all = [...value.completedSteps, ...value.skippedSteps];
  return (
    new Set(all).size === all.length && all.every((step) => step === 1 || (step >= 4 && step <= 15))
  );
}
async function uncertainGuide(): Promise<GuideResult> {
  return { ok: false, error: (await getT())('onboarding.guideUnconfirmed') };
}
async function currentOwner(owner: GuideOwner): Promise<boolean> {
  try {
    return (await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok;
  } catch {
    return false;
  }
}
async function readGuideProfile(owner: GuideOwner): Promise<ProfileView | null> {
  let complete = false;
  const me = await api<ProfileView>('/api/v1/users/me', {
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
    boundedJsonBytes: 65536,
    onHeaders(headers) {
      complete = wholeJson(headers);
    },
  });
  return complete && me?.isSelf === true && me.userId === owner.userId ? me : null;
}

/** Explicit owner-bound guide action; never fabricate a receipt from an absent endpoint. */
export async function recordGuideStep(
  owner: GuideOwner,
  step: GuideStep,
  skipped: boolean,
): Promise<GuideResult> {
  if (step === 'interests' || step === 'privacy' || (step === 'languages' && !skipped))
    return uncertainGuide();
  const index = WEB_ONBOARDING.findIndex((entry) => entry.key === step);
  const entry = WEB_ONBOARDING[index];
  if (!entry || typeof skipped !== 'boolean' || !(await currentOwner(owner)))
    return uncertainGuide();
  const next = WEB_ONBOARDING[index + 1]?.href ?? '/onboarding/done';
  try {
    let skip = skipped;
    if (step === 'photo' && !skipped) {
      const profile = await readGuideProfile(owner);
      if (!profile) return await uncertainGuide();
      const avatar = profile.avatar;
      if (
        avatar != null &&
        (typeof avatar !== 'object' ||
          typeof avatar.id !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(avatar.id) ||
          (avatar.status !== undefined && avatar.status !== 'READY'))
      )
        return await uncertainGuide();
      skip = avatar == null;
    }
    const confirmed: number[] = [];
    for (const number of entry.steps) {
      if (!(await currentOwner(owner))) return await uncertainGuide();
      let complete = false;
      const view = await api<OnboardingView>(`/api/v1/users/me/onboarding/steps/${number}`, {
        method: 'POST',
        body: { skipped: skip },
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
        boundedJsonBytes: 65536,
        onHeaders(headers) {
          complete = wholeJson(headers);
        },
      });
      if (!complete || !canonicalReceipt(view) || !(await currentOwner(owner)))
        return await uncertainGuide();
      // A second device may have legitimately finished the optional guide; no new step is claimed.
      if (view.state === 'COMPLETED') return { ok: true, next: '/feed' };
      confirmed.push(number);
      if (
        !confirmed.every(
          (id) => view.completedSteps.includes(id) || (skip && view.skippedSteps.includes(id)),
        )
      )
        return await uncertainGuide();
    }
    return { ok: true, next };
  } catch {
    return uncertainGuide();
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
  owner: GuideOwner,
  step: GuideStep,
  skipped: boolean,
  leave: boolean,
): Promise<GuideResult> {
  if (typeof leave !== 'boolean') return uncertainGuide();
  const result = await recordGuideStep(owner, step, skipped);
  if (!result.ok) return result;
  return { ok: true, next: step === 'welcome' && skipped && leave ? '/feed' : result.next };
}

export async function finishGuide(owner: GuideOwner): Promise<GuideResult> {
  if (!(await currentOwner(owner))) return uncertainGuide();
  try {
    let complete = false;
    const view = await api<OnboardingView>('/api/v1/users/me/onboarding/complete', {
      method: 'POST',
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
      boundedJsonBytes: 65536,
      onHeaders(headers) {
        complete = wholeJson(headers);
      },
    });
    if (
      !complete ||
      !canonicalReceipt(view) ||
      view.state !== 'COMPLETED' ||
      view.currentStep !== 15 ||
      !(await currentOwner(owner))
    )
      return await uncertainGuide();
    // Do not mutate an analytics cookie in the completion response: that can replace
    // the current Flight tree before the acknowledged navigation. The current-owner
    // client tracks only this authoritative newlyCompleted bit through its consent gate.
    return { ok: true, next: '/feed', newlyCompleted: view.newlyCompleted };
  } catch {
    return uncertainGuide();
  }
}

export async function saveOnboardingProfile(
  previous: ActionResult,
  data: FormData,
): Promise<GuideProfileResult> {
  const t = await getT();
  const uncertain = { ok: false, code: 'GUIDE_REVIEW', error: t('onboarding.guideUnconfirmed') };
  const userId = data.get('expectedProfileUserId'),
    binding = data.get('expectedProfileBinding');
  if (typeof userId !== 'string' || typeof binding !== 'string') return uncertain;
  const owner = { userId, binding };
  if (!(await currentOwner(owner))) return uncertain;
  const skipped = data.get('skipGuide') === '1';
  if (!skipped) {
    const current = ownProfileDraft(await readGuideProfile(owner).catch(() => null));
    if (current?.userId !== owner.userId) return uncertain;
    const patch = new FormData();
    patch.set('expectedProfileUserId', owner.userId);
    patch.set('expectedProfileBinding', owner.binding);
    patch.set('handle', current.handle);
    let changed = false;
    for (const field of editableGuideProfileFields) {
      const value = data.get(field),
        initial = data.get(`initial-${field}`);
      if (typeof value !== 'string' || typeof initial !== 'string') return uncertain;
      if (value.trim() === initial.trim()) continue;
      // Never overwrite an already-visible changed same field from a stale rendered form.
      if (current[field].trim() !== initial.trim()) return uncertain;
      patch.set(field, value);
      changed = true;
    }
    if (changed) {
      const saved = await updateOnboardingProfile(previous, patch);
      if (!saved.ok) return saved;
    }
  }
  const recorded = await recordGuideStep(owner, 'profile', skipped);
  return recorded.ok ? { ok: true, next: recorded.next } : uncertain;
}
