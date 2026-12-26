import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { queueAnalyticsEvent } from '@/lib/analytics/pending';
import { resumeOnboarding, type OnboardingView } from '@/lib/onboarding';
import {
  returningOnboardingDestination,
  signupOnboardingDestination,
} from '@/lib/onboarding-session';
import { ownProfileDraft } from './profile-draft';
import { updateOnboardingProfile } from '../settings/settings-actions';
import { verifyCurrentStepUpScope } from '../settings/security/step-up-actions';
import {
  advanceGuide,
  finishGuide,
  recordGuideStep,
  saveOnboardingProfile,
} from './onboarding-actions';

vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(path);
  },
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('@/lib/analytics/pending', () => ({ queueAnalyticsEvent: vi.fn() }));
vi.mock('../settings/security/passkey-session', () => ({
  currentPasskeyBinding: () => Promise.resolve('fixture-binding'),
}));
vi.mock('../settings/security/step-up-actions', () => ({ verifyCurrentStepUpScope: vi.fn() }));
vi.mock('../settings/settings-actions', () => ({ updateOnboardingProfile: vi.fn() }));

const absent: OnboardingView = {
  state: 'NOT_STARTED',
  currentStep: 1,
  completedSteps: [],
  skippedSteps: [],
  newlyCompleted: false,
};
const started: OnboardingView = { ...absent, state: 'IN_PROGRESS' };
const finished: OnboardingView = {
  ...started,
  state: 'COMPLETED',
  currentStep: 15,
  newlyCompleted: true,
};
const owner = {
  isSelf: true,
  userId: '0191bedb-95c0-7000-8000-000000000021',
  handle: 'guide-owner',
  bio: 'Existing bio',
  pronouns: 'they/them',
  locationText: 'Pune',
  workplace: 'Existing workplace',
  education: 'Existing education',
};
const scope = { userId: owner.userId, binding: 'fixture-binding' };
function receipt(value: unknown, headers = new Headers({ 'content-type': 'application/json' })) {
  return (_path: string, options?: Parameters<typeof api>[1]) => {
    options?.onHeaders?.(headers);
    return Promise.resolve(value as never);
  };
}
function profileForm(bio = 'New bio') {
  const data = new FormData();
  data.set('expectedProfileUserId', owner.userId);
  data.set('expectedProfileBinding', scope.binding);
  data.set('initial-bio', owner.bio);
  data.set('bio', bio);
  data.set('initial-pronouns', owner.pronouns);
  data.set('pronouns', owner.pronouns);
  data.set('initial-locationText', owner.locationText);
  data.set('locationText', owner.locationText);
  return data;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValue({ ok: true });
});

it('resumes web-visible unresolved screens, not auth or missing native-only steps', () => {
  expect(resumeOnboarding(absent)).toBe('/feed');
  expect(resumeOnboarding(started)).toBe('/onboarding');
  expect(resumeOnboarding({ ...started, completedSteps: [1], skippedSteps: [9] })).toBe(
    '/onboarding/profile',
  );
  expect(
    resumeOnboarding({ ...started, completedSteps: [1, 4, 5, 6, 7, 8, 9, 10, 12, 13, 14, 15] }),
  ).toBe('/onboarding/done');
  expect(resumeOnboarding(finished)).toBe('/feed');
});

it('only reads progress on returning sign-in and sends untouched accounts to feed', async () => {
  vi.mocked(api).mockResolvedValueOnce(absent);
  expect(await returningOnboardingDestination()).toBe('/feed');
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me/onboarding');
});

it('starts only genuine signup, including compatibility when the additive endpoint is absent', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(started)
    .mockRejectedValueOnce(new ApiError(404, undefined, 'Missing'));
  expect(await signupOnboardingDestination()).toBe('/onboarding');
  expect(await signupOnboardingDestination()).toBe('/onboarding');
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me/onboarding/start', {
    method: 'POST',
    expectedStatus: 200,
  });
  expect(queueAnalyticsEvent).not.toHaveBeenCalled();
});

it('records an exact skipped step only for rendered owner and complete native receipt', async () => {
  vi.mocked(api)
    .mockImplementationOnce(receipt({ ...started, skippedSteps: [9] }))
    .mockImplementationOnce(receipt(started));
  expect(await recordGuideStep(scope, 'languages', true)).toEqual({
    ok: true,
    next: '/onboarding/profile',
  });
  expect(api).toHaveBeenNthCalledWith(
    1,
    '/api/v1/users/me/onboarding/steps/9',
    expect.objectContaining({
      method: 'POST',
      body: { skipped: true },
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
    }),
  );
  expect(await recordGuideStep(scope, 'languages', true)).toEqual({
    ok: false,
    error: 'onboarding.guideUnconfirmed',
  });
});
it('never accepts missing or stale owner or malformed complete native progress, no legacy404 success', async () => {
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValueOnce({ ok: false });
  expect(await recordGuideStep(scope, 'welcome', false)).toMatchObject({ ok: false });
  expect(api).not.toHaveBeenCalled();
  for (const value of [
    { ...started, completedSteps: [1, 2] },
    { ...started, completedSteps: [1, 1] },
    { ...started, completedSteps: [1], skippedSteps: [1] },
  ]) {
    vi.mocked(api).mockImplementationOnce(receipt(value));
    expect(await recordGuideStep(scope, 'welcome', false)).toMatchObject({ ok: false });
  }
  vi.mocked(api).mockRejectedValueOnce(new ApiError(404, undefined, 'Missing'));
  expect(await recordGuideStep(scope, 'welcome', false)).toMatchObject({ ok: false });
});
it('records no progress for refused profile save', async () => {
  vi.mocked(api).mockImplementationOnce(receipt(owner));
  vi.mocked(updateOnboardingProfile).mockResolvedValueOnce({ ok: false, error: 'Refused' });
  expect(await saveOnboardingProfile({ ok: false }, profileForm())).toEqual({
    ok: false,
    error: 'Refused',
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/users/me',
    expect.objectContaining({ expectedStatus: 200, noRetry: true, rejectRedirect: true }),
  );
});
it('records all canonical profile steps cumulatively after acknowledged sparse write', async () => {
  vi.mocked(updateOnboardingProfile).mockResolvedValueOnce({ ok: true });
  vi.mocked(api).mockImplementationOnce(receipt(owner));
  const steps = [4, 5, 7, 10];
  steps.forEach((_, index) =>
    vi
      .mocked(api)
      .mockImplementationOnce(receipt({ ...started, completedSteps: steps.slice(0, index + 1) })),
  );
  expect(await saveOnboardingProfile({ ok: false }, profileForm())).toEqual({
    ok: true,
    next: '/onboarding/photo',
  });
  expect(vi.mocked(api).mock.calls.map(([path]) => path)).toEqual([
    '/api/v1/users/me',
    ...steps.map((step) => `/api/v1/users/me/onboarding/steps/${step}`),
  ]);
  const patch = vi.mocked(updateOnboardingProfile).mock.calls[0]?.[1];
  expect(patch && Object.fromEntries(patch)).toEqual({
    handle: owner.handle,
    bio: 'New bio',
    expectedProfileUserId: owner.userId,
    expectedProfileBinding: 'fixture-binding',
  });
});
it('rejects partial/cumulative profile receipts and does not repeat earlier mutations', async () => {
  vi.mocked(api)
    .mockImplementationOnce(receipt({ ...started, completedSteps: [4] }))
    .mockImplementationOnce(receipt({ ...started, completedSteps: [5] }));
  expect(await recordGuideStep(scope, 'profile', false)).toMatchObject({ ok: false });
  expect(api).toHaveBeenCalledTimes(2);
});
it('photo continuation uses exact current own persisted avatar or explicit optional skip, not unavailable profile', async () => {
  vi.mocked(api)
    .mockImplementationOnce(receipt(owner))
    .mockImplementationOnce(receipt({ ...started, skippedSteps: [6] }));
  expect(await recordGuideStep(scope, 'photo', false)).toEqual({
    ok: true,
    next: '/onboarding/interests',
  });
  expect(api).toHaveBeenNthCalledWith(
    2,
    '/api/v1/users/me/onboarding/steps/6',
    expect.objectContaining({
      method: 'POST',
      body: { skipped: true },
      expectedStatus: 200,
      noRetry: true,
    }),
  );
  vi.mocked(api).mockRejectedValueOnce(new ApiError(404, undefined, 'Missing profile'));
  expect(await recordGuideStep(scope, 'photo', false)).toMatchObject({ ok: false });
  vi.mocked(api).mockImplementationOnce(receipt({ ...owner, avatar: { id: 'bad' } }));
  expect(await recordGuideStep(scope, 'photo', false)).toMatchObject({ ok: false });
});
it('Finish returns native newlyCompleted marker once, no cookie mutation and never 404 success', async () => {
  vi.mocked(api)
    .mockImplementationOnce(receipt(finished))
    .mockImplementationOnce(receipt({ ...finished, newlyCompleted: false }))
    .mockRejectedValueOnce(new ApiError(404, undefined, 'Missing'));
  expect(await finishGuide(scope)).toEqual({ ok: true, next: '/feed', newlyCompleted: true });
  expect(await finishGuide(scope)).toEqual({ ok: true, next: '/feed', newlyCompleted: false });
  expect(await finishGuide(scope)).toMatchObject({ ok: false });
  expect(queueAnalyticsEvent).not.toHaveBeenCalled();
  expect(api).toHaveBeenNthCalledWith(
    1,
    '/api/v1/users/me/onboarding/complete',
    expect.objectContaining({
      method: 'POST',
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
    }),
  );
});
it('does not report Finish during outage, incomplete headers or changed post-receipt owner', async () => {
  vi.mocked(api)
    .mockRejectedValueOnce(new ApiError(503, undefined, 'Unavailable'))
    .mockImplementationOnce(receipt(started))
    .mockImplementationOnce(
      receipt(
        finished,
        new Headers({ 'content-range': 'bytes 0-99/200', 'content-type': 'application/json' }),
      ),
    );
  for (let i = 0; i < 3; i++) expect(await finishGuide(scope)).toMatchObject({ ok: false });
  vi.mocked(verifyCurrentStepUpScope)
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: false });
  vi.mocked(api).mockImplementationOnce(receipt(finished));
  expect(await finishGuide(scope)).toMatchObject({ ok: false });
  expect(queueAnalyticsEvent).not.toHaveBeenCalled();
});

it('initializes solely from an actual own-profile receipt, not an unavailable or foreign read', () => {
  expect(ownProfileDraft(owner)).toEqual({
    userId: owner.userId,
    handle: owner.handle,
    bio: owner.bio,
    pronouns: owner.pronouns,
    locationText: owner.locationText,
  });
  expect(ownProfileDraft(null)).toBeNull();
  expect(ownProfileDraft({ ...owner, isSelf: false })).toBeNull();
  expect(ownProfileDraft({ ...owner, bio: { malformed: true } })).toBeNull();
});

it('never writes when own read failed, active account changed, or rendered session marker is stale', async () => {
  vi.mocked(api)
    .mockRejectedValueOnce(new ApiError(503, undefined, 'Unavailable'))
    .mockImplementationOnce(receipt({ ...owner, userId: '0191bedb-95c0-7000-8000-000000000022' }));
  for (let i = 0; i < 2; i++)
    expect(await saveOnboardingProfile({ ok: false }, profileForm())).toMatchObject({
      ok: false,
      code: 'GUIDE_REVIEW',
    });
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValueOnce({ ok: false });
  expect(await saveOnboardingProfile({ ok: false }, profileForm())).toMatchObject({
    ok: false,
    code: 'GUIDE_REVIEW',
  });
  expect(updateOnboardingProfile).not.toHaveBeenCalled();
});
it('clears explicit field and preserves an untouched remote change, refuses stale changed same field', async () => {
  const progress = [4, 5, 7, 10].map((_step, index, all) => ({
    ...started,
    completedSteps: all.slice(0, index + 1),
  }));
  vi.mocked(api).mockImplementationOnce(receipt(owner));
  progress.forEach((value) => vi.mocked(api).mockImplementationOnce(receipt(value)));
  vi.mocked(api).mockImplementationOnce(receipt({ ...owner, bio: 'Changed elsewhere' }));
  progress.forEach((value) => vi.mocked(api).mockImplementationOnce(receipt(value)));
  vi.mocked(api).mockImplementationOnce(receipt({ ...owner, bio: 'New elsewhere' }));
  vi.mocked(updateOnboardingProfile).mockResolvedValueOnce({ ok: true });
  expect(await saveOnboardingProfile({ ok: false }, profileForm(''))).toEqual({
    ok: true,
    next: '/onboarding/photo',
  });
  const patch = vi.mocked(updateOnboardingProfile).mock.calls[0]?.[1];
  expect(patch && Object.fromEntries(patch)).toEqual({
    handle: owner.handle,
    bio: '',
    expectedProfileUserId: owner.userId,
    expectedProfileBinding: 'fixture-binding',
  });
  expect(await saveOnboardingProfile({ ok: false }, profileForm(owner.bio))).toEqual({
    ok: true,
    next: '/onboarding/photo',
  });
  expect(await saveOnboardingProfile({ ok: false }, profileForm('Explicit new'))).toMatchObject({
    ok: false,
    code: 'GUIDE_REVIEW',
  });
  expect(updateOnboardingProfile).toHaveBeenCalledTimes(1);
});
it('preserves optional profile skip without reading or changing fields, full native skipped receipts required', async () => {
  const form = profileForm('Changed field');
  form.set('skipGuide', '1');
  const steps = [4, 5, 7, 10];
  steps.forEach((_, index) =>
    vi
      .mocked(api)
      .mockImplementationOnce(receipt({ ...started, skippedSteps: steps.slice(0, index + 1) })),
  );
  expect(await saveOnboardingProfile({ ok: false }, form)).toEqual({
    ok: true,
    next: '/onboarding/photo',
  });
  expect(updateOnboardingProfile).not.toHaveBeenCalled();
  expect(api).toHaveBeenCalledTimes(4);
});
it('preserves welcome continue or explicit skip-and-leave, never advances on unavailable native receipt', async () => {
  vi.mocked(api)
    .mockImplementationOnce(receipt({ ...started, completedSteps: [1] }))
    .mockImplementationOnce(receipt({ ...started, skippedSteps: [1] }))
    .mockRejectedValueOnce(new ApiError(503, undefined, 'Unavailable'));
  expect(await advanceGuide(scope, 'welcome', false, false)).toEqual({
    ok: true,
    next: '/onboarding/languages',
  });
  expect(await advanceGuide(scope, 'welcome', true, true)).toEqual({ ok: true, next: '/feed' });
  expect(await advanceGuide(scope, 'welcome', false, false)).toMatchObject({ ok: false });
});
