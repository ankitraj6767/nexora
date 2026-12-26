import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { verifyCurrentStepUpScope } from '../settings/security/step-up-actions';
import {
  acceptSuggestion,
  dismissSuggestion,
  joinSuggestedCommunity,
  dismissSuggestedCommunity,
} from './discover-actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('../settings/security/step-up-actions', () => ({ verifyCurrentStepUpScope: vi.fn() }));
const owner = { userId: 'owner', binding: 'session' };
const id = '00000000-0000-4000-8000-000000000001',
  requestId = '00000000-0000-4000-8000-000000000002';
const review = { ok: false, code: 'SUGGESTION_REVIEW' };
function community(state: 'JOINABLE' | 'JOINED' | 'REQUESTED') {
  return {
    id,
    canRead: true,
    viewerBanned: false,
    quarantined: false,
    viewerRole: state === 'JOINED' ? 'MEMBER' : null,
    viewerRequestPending: state === 'REQUESTED',
  };
}
function response(value: unknown, headers = new Headers({ 'content-type': 'application/json' })) {
  return (_path: string, options?: Parameters<typeof api>[1]) => {
    options?.onHeaders?.(headers);
    return Promise.resolve(value as never);
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValue({ ok: true });
});
it.each(['JOINED', 'REQUESTED'] as const)(
  'already current %s receipt does not dispatch another join or acceptance',
  async (state) => {
    vi.mocked(api).mockImplementationOnce(response(community(state)));
    expect(await joinSuggestedCommunity(owner, id)).toEqual({ ok: true, state, changed: false });
    expect(api).toHaveBeenCalledExactlyOnceWith(
      `/api/v1/communities/${id}`,
      expect.objectContaining({
        method: 'GET',
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
      }),
    );
  },
);
it.each(['JOINED', 'REQUESTED'] as const)(
  'exact native %s receipt plus own current membership state then one optional acceptance',
  async (state) => {
    const native =
      state === 'JOINED'
        ? { state, community: community('JOINED'), requestId: null }
        : { state, requestId, community: null };
    vi.mocked(api)
      .mockImplementationOnce(response(community('JOINABLE')))
      .mockImplementationOnce(response(native))
      .mockImplementationOnce(response(community(state)))
      .mockResolvedValueOnce(undefined);
    expect(await joinSuggestedCommunity(owner, id)).toEqual({ ok: true, state, changed: true });
    expect(api).toHaveBeenNthCalledWith(
      2,
      `/api/v1/communities/${id}/join`,
      expect.objectContaining({
        method: 'POST',
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
      }),
    );
    expect(api).toHaveBeenNthCalledWith(4, `/api/v1/recommendations/COMMUNITIES/${id}/accept`, {
      method: 'POST',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    expect(api).toHaveBeenCalledTimes(4);
  },
);
it('withholds wrong own membership, banned/quarantined or unreadable current row before join', async () => {
  for (const value of [
    { ...community('JOINABLE'), id: requestId },
    { ...community('JOINABLE'), canRead: false },
    { ...community('JOINABLE'), viewerBanned: true },
    { ...community('JOINABLE'), quarantined: true },
  ]) {
    vi.mocked(api).mockClear().mockImplementationOnce(response(value));
    expect(await joinSuggestedCommunity(owner, id)).toEqual(review);
    expect(api).toHaveBeenCalledTimes(1);
  }
});
it('wrong REQUESTED/JOINED receipt or own durable readback cannot invent membership or acceptance', async () => {
  for (const value of [
    { state: 'REQUESTED', requestId: 'invalid', community: null },
    { state: 'JOINED', community: { ...community('JOINED'), id: requestId } },
    { state: 'JOINED', community: community('JOINABLE') },
  ]) {
    vi.mocked(api)
      .mockClear()
      .mockImplementationOnce(response(community('JOINABLE')))
      .mockImplementationOnce(response(value));
    expect(await joinSuggestedCommunity(owner, id)).toEqual(review);
    expect(api).toHaveBeenCalledTimes(2);
  }
  vi.mocked(api)
    .mockClear()
    .mockImplementationOnce(response(community('JOINABLE')))
    .mockImplementationOnce(response({ state: 'REQUESTED', requestId, community: null }))
    .mockImplementationOnce(response(community('JOINED')));
  expect(await joinSuggestedCommunity(owner, id)).toEqual(review);
  expect(api).toHaveBeenCalledTimes(3);
});
it('acceptance outage leaves confirmed current membership real; stale owner sends no action', async () => {
  vi.mocked(api)
    .mockImplementationOnce(response(community('JOINABLE')))
    .mockImplementationOnce(response({ state: 'JOINED', community: community('JOINED') }))
    .mockImplementationOnce(response(community('JOINED')))
    .mockRejectedValueOnce(new ApiError(503, undefined, 'unavailable'));
  expect(await joinSuggestedCommunity(owner, id)).toEqual({
    ok: true,
    state: 'JOINED',
    changed: true,
  });
  vi.mocked(api).mockClear();
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValue({ ok: false });
  expect(await joinSuggestedCommunity(owner, id)).toEqual(review);
  expect(await dismissSuggestedCommunity(owner, id)).toEqual(review);
  expect(api).not.toHaveBeenCalled();
});
it('community dismiss exact native204 and current owner; old unscoped feedback cannot mutate', async () => {
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await dismissSuggestedCommunity(owner, id)).toEqual({ ok: true });
  expect(api).toHaveBeenCalledExactlyOnceWith(`/api/v1/recommendations/COMMUNITIES/${id}/dismiss`, {
    method: 'POST',
    expectedStatus: 204,
    noRetry: true,
    rejectRedirect: true,
  });
  vi.mocked(verifyCurrentStepUpScope)
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: false });
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await dismissSuggestedCommunity(owner, id)).toEqual(review);
  expect(await acceptSuggestion('COMMUNITIES', id)).toEqual(review);
  expect(await dismissSuggestion('COMMUNITIES', id)).toEqual(review);
  expect(api).toHaveBeenCalledTimes(2);
});
