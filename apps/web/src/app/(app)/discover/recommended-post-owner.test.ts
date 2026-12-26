import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { verifyCurrentStepUpScope } from '../settings/security/step-up-actions';
import { notInterestedInPost } from './discover-actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('../settings/security/step-up-actions', () => ({ verifyCurrentStepUpScope: vi.fn() }));
const owner = { userId: 'owner', binding: 'session' };
const postId = '00000000-0000-4000-8000-000000000001';
const review = { ok: false, code: 'SUGGESTION_REVIEW' };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValue({ ok: true });
});
it('records one exact native current owner204 with authoritative post id and Discover feed context', async () => {
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await notInterestedInPost(owner, postId)).toEqual({ ok: true });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/feed/signals/NOT_INTERESTED', {
    method: 'POST',
    body: { postId, feedKind: 'DISCOVER' },
    expectedStatus: 204,
    noRetry: true,
    rejectRedirect: true,
  });
  expect(verifyCurrentStepUpScope).toHaveBeenCalledTimes(2);
});
it('invalid post or stale owner cannot dispatch', async () => {
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValue({ ok: false });
  expect(await notInterestedInPost(owner, postId)).toEqual(review);
  expect(await notInterestedInPost(owner, 'invalid')).toEqual(review);
  expect(api).not.toHaveBeenCalled();
});
it('wrong native status, missing receipt or changed post-receipt owner never yields a confirmed signal', async () => {
  vi.mocked(api).mockRejectedValueOnce(new ApiError(200, undefined, 'wrong status'));
  expect(await notInterestedInPost(owner, postId)).toEqual(review);
  vi.mocked(api).mockRejectedValueOnce(new Error('lost receipt'));
  expect(await notInterestedInPost(owner, postId)).toEqual(review);
  vi.mocked(verifyCurrentStepUpScope)
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: false });
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await notInterestedInPost(owner, postId)).toEqual(review);
  expect(api).toHaveBeenCalledTimes(3);
});
