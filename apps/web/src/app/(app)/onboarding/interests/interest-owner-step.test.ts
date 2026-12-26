import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { recordOwnedInterestStep, recordGuideStep } from '../onboarding-actions';
import { verifyCurrentStepUpScope } from '../../settings/security/step-up-actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('../../settings/security/step-up-actions', () => ({ verifyCurrentStepUpScope: vi.fn() }));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));
const progress = {
  state: 'IN_PROGRESS',
  currentStep: 9,
  completedSteps: [1, 8],
  skippedSteps: [],
  newlyCompleted: true,
};
function receipt(value: unknown) {
  return (_path: string, options?: Parameters<typeof api>[1]) => {
    options?.onHeaders?.(new Headers({ 'content-type': 'application/json' }));
    return Promise.resolve(value as never);
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValue({ ok: true });
});
it('accepts exact owner step8 completion or explicit skip, not generic local navigation', async () => {
  vi.mocked(api).mockImplementationOnce(receipt(progress));
  expect(await recordOwnedInterestStep('owner', 'binding', false)).toEqual({
    ok: true,
    next: '/onboarding/people',
  });
  expect(api).toHaveBeenNthCalledWith(
    1,
    '/api/v1/users/me/onboarding/steps/8',
    expect.objectContaining({
      method: 'POST',
      body: { skipped: false },
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
    }),
  );
  vi.mocked(api).mockImplementationOnce(
    receipt({ ...progress, completedSteps: [1], skippedSteps: [8] }),
  );
  expect(await recordOwnedInterestStep('owner', 'binding', true)).toEqual({
    ok: true,
    next: '/onboarding/people',
  });
  expect(
    await recordGuideStep({ userId: 'owner', binding: 'binding' }, 'interests', true),
  ).toMatchObject({ ok: false });
  expect(api).toHaveBeenCalledTimes(2);
});
it('does not advance on 404, wrong step, skipped instead of save, or changed owner', async () => {
  for (const value of [
    { ...progress, completedSteps: [1] },
    { ...progress, completedSteps: [1], skippedSteps: [8] },
    null,
  ]) {
    vi.mocked(api).mockImplementationOnce(receipt(value));
    expect(await recordOwnedInterestStep('owner', 'binding', false)).toMatchObject({ ok: false });
  }
  vi.mocked(api).mockRejectedValueOnce(new ApiError(404, undefined, 'missing'));
  expect(await recordOwnedInterestStep('owner', 'binding', false)).toMatchObject({ ok: false });
  vi.mocked(verifyCurrentStepUpScope)
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: false });
  vi.mocked(api).mockImplementationOnce(receipt(progress));
  expect(await recordOwnedInterestStep('owner', 'binding', false)).toMatchObject({ ok: false });
});
