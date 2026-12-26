import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { recordOwnedLanguageStep } from '../onboarding-actions';
import { verifyCurrentStepUpScope } from '../../settings/security/step-up-actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('../../settings/security/step-up-actions', () => ({ verifyCurrentStepUpScope: vi.fn() }));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));
const progress = {
  state: 'IN_PROGRESS',
  currentStep: 4,
  completedSteps: [1, 9],
  skippedSteps: [],
  newlyCompleted: false,
};
function receipt(value: unknown, headers = new Headers({ 'content-type': 'application/json' })) {
  return (_route: string, options?: Parameters<typeof api>[1]) => {
    options?.onHeaders?.(headers);
    return Promise.resolve(value as never);
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValue({ ok: true });
});
it('records only the exact current owner canonical step9 with complete receipt', async () => {
  vi.mocked(api).mockImplementationOnce(receipt(progress));
  expect(await recordOwnedLanguageStep('owner', 'binding')).toEqual({
    ok: true,
    next: '/onboarding/profile',
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/users/me/onboarding/steps/9',
    expect.objectContaining({
      method: 'POST',
      body: { skipped: false },
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
    }),
  );
});
it('does not record from a stale owner', async () => {
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValueOnce({ ok: false });
  expect(await recordOwnedLanguageStep('owner', 'binding')).toMatchObject({ ok: false });
  expect(api).not.toHaveBeenCalled();
});
it.each([
  { ...progress, completedSteps: [1] },
  { ...progress, completedSteps: [1], skippedSteps: [9] },
  null,
])('does not fabricate a language step completion', async (value) => {
  vi.mocked(api).mockImplementationOnce(receipt(value));
  expect(await recordOwnedLanguageStep('owner', 'binding')).toMatchObject({ ok: false });
});
