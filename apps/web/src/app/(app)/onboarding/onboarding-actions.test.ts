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
vi.mock('../settings/settings-actions', () => ({ updateOnboardingProfile: vi.fn() }));

const absent: OnboardingView = {
  state: 'NOT_STARTED',
  currentStep: 1,
  completedSteps: [],
  skippedSteps: [],
  newlyCompleted: false,
};
const started: OnboardingView = { ...absent, state: 'IN_PROGRESS' };
const finished: OnboardingView = { ...started, state: 'COMPLETED', newlyCompleted: true };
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
function profileForm(bio = 'New bio') {
  const data = new FormData();
  data.set('expectedProfileUserId', owner.userId);
  data.set('initial-bio', owner.bio);
  data.set('bio', bio);
  data.set('initial-pronouns', owner.pronouns);
  data.set('pronouns', owner.pronouns);
  data.set('initial-locationText', owner.locationText);
  data.set('locationText', owner.locationText);
  return data;
}

beforeEach(() => vi.resetAllMocks());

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

it('records an exact skipped step and does not report a malformed or unconfirmed acknowledgement as accepted', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ ...started, skippedSteps: [9] })
    .mockResolvedValueOnce(started);
  expect(await recordGuideStep('languages', true)).toEqual({
    ok: true,
    next: '/onboarding/profile',
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me/onboarding/steps/9', {
    method: 'POST',
    body: { skipped: true },
    expectedStatus: 200,
  });
  expect(await recordGuideStep('languages', true)).toEqual({
    ok: false,
    error: 'common.genericError',
  });
});

it('records no progress for a refused profile save', async () => {
  vi.mocked(api).mockResolvedValueOnce(owner);
  vi.mocked(updateOnboardingProfile).mockResolvedValueOnce({ ok: false, error: 'Refused' });
  expect(await saveOnboardingProfile({ ok: false }, profileForm())).toEqual({
    ok: false,
    error: 'Refused',
  });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me', { expectedStatus: 200 });
});

it('records the canonical profile steps after the real profile save succeeds', async () => {
  vi.mocked(updateOnboardingProfile).mockResolvedValueOnce({ ok: true });
  vi.mocked(api)
    .mockResolvedValueOnce(owner)
    .mockResolvedValueOnce({ ...started, completedSteps: [4] })
    .mockResolvedValueOnce({ ...started, completedSteps: [4, 5] })
    .mockResolvedValueOnce({ ...started, completedSteps: [4, 5, 7] })
    .mockResolvedValueOnce({ ...started, completedSteps: [4, 5, 7, 10] });
  expect(await saveOnboardingProfile({ ok: false }, profileForm())).toEqual({ ok: true });
  expect(vi.mocked(api).mock.calls.map(([path]) => path)).toEqual([
    '/api/v1/users/me',
    ...[4, 5, 7, 10].map((step) => `/api/v1/users/me/onboarding/steps/${step}`),
  ]);
  const patch = vi.mocked(updateOnboardingProfile).mock.calls[0]?.[1];
  expect(patch && Object.fromEntries(patch)).toEqual({
    handle: owner.handle,
    bio: 'New bio',
    expectedProfileUserId: owner.userId,
    expectedProfileBinding: 'fixture-binding',
  });
});

it('photo continuation requires an extant avatar, never claims an unavailable profile was skipped', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: 'fixture' })
    .mockResolvedValueOnce({ ...started, skippedSteps: [6] });
  expect(await recordGuideStep('photo', false)).toEqual({
    ok: true,
    next: '/onboarding/interests',
  });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/users/me/onboarding/steps/6', {
    method: 'POST',
    body: { skipped: true },
    expectedStatus: 200,
  });
  vi.mocked(api).mockRejectedValueOnce(new ApiError(404, undefined, 'Missing profile'));
  expect(await recordGuideStep('photo', false)).toEqual({
    ok: false,
    error: 'common.genericError',
  });
});

it('explicit Finish queues analytics only once for a new durable completion, not an already finished or legacy server', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(finished)
    .mockResolvedValueOnce({ ...finished, newlyCompleted: false })
    .mockRejectedValueOnce(new ApiError(404, undefined, 'Missing'));
  for (let i = 0; i < 3; i++) expect(await finishGuide(null)).toEqual({ ok: true, next: '/feed' });
  expect(queueAnalyticsEvent).toHaveBeenCalledExactlyOnceWith('onboarding_completed', {});
});

it('keeps explicit Finish recoverable on outage or malformed receipt without analytics', async () => {
  vi.mocked(api)
    .mockRejectedValueOnce(new ApiError(503, undefined, 'Unavailable'))
    .mockResolvedValueOnce(started);
  for (let i = 0; i < 2; i++)
    expect(await finishGuide(null)).toEqual({ ok: false, error: 'common.genericError' });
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

it('never writes when the own read failed or the active account changed', async () => {
  vi.mocked(api)
    .mockRejectedValueOnce(new ApiError(503, undefined, 'Unavailable'))
    .mockResolvedValueOnce({ ...owner, userId: '0191bedb-95c0-7000-8000-000000000022' });
  for (let i = 0; i < 2; i++)
    expect(await saveOnboardingProfile({ ok: false }, profileForm())).toEqual({
      ok: false,
      error: 'common.genericError',
    });
  expect(updateOnboardingProfile).not.toHaveBeenCalled();
});

it('explicitly clearing a visible field writes only that field, and unchanged form does not rewrite remote data', async () => {
  const progress = [4, 5, 7, 10].map((_step, index, all) => ({
    ...started,
    completedSteps: all.slice(0, index + 1),
  }));
  vi.mocked(api).mockResolvedValueOnce(owner);
  progress.forEach((receipt) => vi.mocked(api).mockResolvedValueOnce(receipt));
  vi.mocked(api).mockResolvedValueOnce({ ...owner, bio: 'Changed elsewhere' });
  progress.forEach((receipt) => vi.mocked(api).mockResolvedValueOnce(receipt));
  vi.mocked(updateOnboardingProfile).mockResolvedValueOnce({ ok: true });
  expect(await saveOnboardingProfile({ ok: false }, profileForm(''))).toEqual({ ok: true });
  const patch = vi.mocked(updateOnboardingProfile).mock.calls[0]?.[1];
  expect(patch && Object.fromEntries(patch)).toEqual({
    handle: owner.handle,
    bio: '',
    expectedProfileUserId: owner.userId,
    expectedProfileBinding: 'fixture-binding',
  });
  expect(await saveOnboardingProfile({ ok: false }, profileForm(owner.bio))).toEqual({ ok: true });
  expect(updateOnboardingProfile).toHaveBeenCalledTimes(1);
});

it('returns only an acknowledged explicit continuation for client document navigation', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ ...started, completedSteps: [1] })
    .mockRejectedValueOnce(new ApiError(503, undefined, 'Unavailable'));
  expect(await advanceGuide('welcome', false, false, null)).toEqual({
    ok: true,
    next: '/onboarding/languages',
  });
  expect(await advanceGuide('welcome', false, false, null)).toEqual({
    ok: false,
    error: 'common.genericError',
  });
});
