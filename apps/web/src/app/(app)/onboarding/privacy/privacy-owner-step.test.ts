import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ api: vi.fn(), token: vi.fn(), analytics: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: mocks.api,
}));
vi.mock('@/lib/session', () => ({ getAccessToken: mocks.token }));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));
vi.mock('@/lib/analytics/pending', () => ({ queueAnalyticsEvent: mocks.analytics }));
import { recordOwnedPrivacyStep, recordGuideStep } from '../onboarding-actions';
import { applyOnboardingPrivacyPreset } from '../../settings/settings-actions';
import { passkeyBinding } from '../../settings/security/passkey-session';
const user = '0195cbb9-ec7a-7501-b234-2ed90fd4c210';
const sid = '0195cbb9-ec7a-7501-b234-2ed90fd4c211';
const other = '0195cbb9-ec7a-7501-b234-2ed90fd4c212';
const token = (session = sid) =>
  'fixture.' +
  Buffer.from(JSON.stringify({ sub: user, sid: session })).toString('base64url') +
  '.fixture';
const binding = passkeyBinding(token(), user)!;
const own = { isSelf: true, userId: user };
const view = {
  state: 'IN_PROGRESS',
  currentStep: 15,
  completedSteps: [14],
  skippedSteps: [],
  newlyCompleted: false,
};
const change = { 'privacy.profile.visibility': 'FRIENDS' };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.token.mockResolvedValue(token());
});
it('withholds both preference and step on replaced session; old unscoped privacy action cannot record', async () => {
  mocks.token.mockResolvedValue(token(other));
  expect(await applyOnboardingPrivacyPreset(user, binding, change)).toMatchObject({ ok: false });
  expect(await recordOwnedPrivacyStep(user, binding, false)).toMatchObject({ ok: false });
  expect(
    await recordGuideStep({ userId: 'owner', binding: 'binding' }, 'privacy', false),
  ).toMatchObject({ ok: false });
  expect(mocks.api).not.toHaveBeenCalled();
});
it.each([true, false])(
  'requires the explicit existing step receipt, not an unrelated resolved step (%s)',
  async (valid) => {
    mocks.api
      .mockResolvedValueOnce(own)
      .mockImplementationOnce(
        (_path: string, options: { onHeaders: (headers: Headers) => void }) => {
          options.onHeaders(new Headers({ 'content-type': 'application/json' }));
          return Promise.resolve({ ...view, completedSteps: valid ? [14] : [13] });
        },
      );
    expect(await recordOwnedPrivacyStep(user, binding, false)).toMatchObject({ ok: valid });
    expect(mocks.api).toHaveBeenNthCalledWith(
      2,
      '/api/v1/users/me/onboarding/steps/14',
      expect.objectContaining({
        method: 'POST',
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
        body: { skipped: false },
      }),
    );
    expect(mocks.api).toHaveBeenCalledTimes(2);
    expect(mocks.analytics).not.toHaveBeenCalled();
  },
);
it('explicit owner-bound skip records only the skipped step and leaves preferences unchanged', async () => {
  mocks.api
    .mockResolvedValueOnce(own)
    .mockImplementationOnce((_path: string, options: { onHeaders: (headers: Headers) => void }) => {
      options.onHeaders(new Headers({ 'content-type': 'application/json' }));
      return Promise.resolve({ ...view, completedSteps: [], skippedSteps: [14] });
    });
  expect(await recordOwnedPrivacyStep(user, binding, true)).toEqual({
    ok: true,
    next: '/onboarding/notifications',
  });
  expect(mocks.api).toHaveBeenCalledTimes(2);
});
it('already-completed native guide resumes feed without fabricating a new step receipt', async () => {
  mocks.api
    .mockResolvedValueOnce(own)
    .mockImplementationOnce((_path: string, options: { onHeaders: (headers: Headers) => void }) => {
      options.onHeaders(new Headers({ 'content-type': 'application/json' }));
      return Promise.resolve({ ...view, state: 'COMPLETED', completedSteps: [] });
    });
  expect(await recordOwnedPrivacyStep(user, binding, false)).toEqual({ ok: true, next: '/feed' });
  expect(mocks.analytics).not.toHaveBeenCalled();
});
