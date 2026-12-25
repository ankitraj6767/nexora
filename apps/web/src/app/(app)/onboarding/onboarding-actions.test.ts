import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { queueAnalyticsEvent } from '@/lib/analytics/pending';
import { resumeOnboarding, type OnboardingView } from '@/lib/onboarding';
import {
  returningOnboardingDestination,
  signupOnboardingDestination,
} from '@/lib/onboarding-session';
import { updateProfile } from '../settings/settings-actions';
import { finishGuide, recordGuideStep, saveOnboardingProfile } from './onboarding-actions';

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
vi.mock('../settings/settings-actions', () => ({ updateProfile: vi.fn() }));

const absent: OnboardingView = {
  state: 'NOT_STARTED',
  currentStep: 1,
  completedSteps: [],
  skippedSteps: [],
  newlyCompleted: false,
};
const started: OnboardingView = { ...absent, state: 'IN_PROGRESS' };
const finished: OnboardingView = { ...started, state: 'COMPLETED', newlyCompleted: true };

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
  vi.mocked(updateProfile).mockResolvedValueOnce({ ok: false, error: 'Refused' });
  expect(await saveOnboardingProfile({ ok: false }, new FormData())).toEqual({
    ok: false,
    error: 'Refused',
  });
  expect(api).not.toHaveBeenCalled();
});

it('records the canonical profile steps after the real profile save succeeds', async () => {
  vi.mocked(updateProfile).mockResolvedValueOnce({ ok: true });
  vi.mocked(api)
    .mockResolvedValueOnce({ ...started, completedSteps: [4] })
    .mockResolvedValueOnce({ ...started, completedSteps: [4, 5] })
    .mockResolvedValueOnce({ ...started, completedSteps: [4, 5, 7] })
    .mockResolvedValueOnce({ ...started, completedSteps: [4, 5, 7, 10] });
  expect(await saveOnboardingProfile({ ok: false }, new FormData())).toEqual({ ok: true });
  expect(vi.mocked(api).mock.calls.map(([path]) => path)).toEqual(
    [4, 5, 7, 10].map((step) => `/api/v1/users/me/onboarding/steps/${step}`),
  );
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
  for (let i = 0; i < 3; i++) await expect(finishGuide({})).rejects.toThrow('/feed');
  expect(queueAnalyticsEvent).toHaveBeenCalledExactlyOnceWith('onboarding_completed', {});
});

it('keeps explicit Finish recoverable on outage or malformed receipt without analytics', async () => {
  vi.mocked(api)
    .mockRejectedValueOnce(new ApiError(503, undefined, 'Unavailable'))
    .mockResolvedValueOnce(started);
  for (let i = 0; i < 2; i++)
    expect(await finishGuide({})).toEqual({ error: 'common.genericError' });
  expect(queueAnalyticsEvent).not.toHaveBeenCalled();
});
