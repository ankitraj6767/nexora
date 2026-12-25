import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { revalidatePath } from 'next/cache';
import { joinCommunity, leaveCommunity } from './community-actions';
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const uuid = (n: string) => '0191bedb-95c0-7000-8000-00000000000' + n;
const community = uuid('1'),
  viewer = uuid('2'),
  request = uuid('3'),
  other = uuid('4');
const scope = { expectedStatus: 200, rejectRedirect: true };
const exact = { expectedStatus: 200, noRetry: true, rejectRedirect: true };
const joined = {
  state: 'JOINED',
  community: {
    id: community,
    viewerRole: 'MEMBER',
    viewerRequestPending: false,
    viewerBanned: false,
    canRead: true,
  },
  requestId: null,
};
const requested = { state: 'REQUESTED', community: null, requestId: request };
const unknown = { ok: false, code: 'COMMUNITY_DECISION_UNCONFIRMED' };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer });
});
it('matches exact JOINED community current membership; no competing revalidate', async () => {
  vi.mocked(api).mockResolvedValueOnce(joined);
  expect(await joinCommunity(community, viewer)).toEqual({ ok: true, state: 'JOINED' });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', scope);
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/communities/${community}/join`, {
    method: 'POST',
    ...exact,
  });
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('matches exact REQUESTED requestId and no contradictory community, preserving optional message', async () => {
  vi.mocked(api).mockResolvedValueOnce(requested);
  expect(await joinCommunity(community, viewer, ' own message ')).toEqual({
    ok: true,
    state: 'REQUESTED',
  });
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/communities/${community}/join`, {
    method: 'POST',
    body: { message: 'own message' },
    ...exact,
  });
});
it.each([
  null,
  {},
  { ...joined, community: { ...joined.community, id: other } },
  { ...joined, community: { ...joined.community, viewerRole: null } },
  { ...joined, community: { ...joined.community, viewerRequestPending: true } },
  { ...joined, community: { ...joined.community, viewerBanned: true } },
  { ...joined, community: { ...joined.community, canRead: false } },
  { ...joined, requestId: request },
  { ...requested, requestId: null },
  { ...requested, community: joined.community },
  { state: 'UNEXPECTED' },
])('wrong, malformed or contradictory union is not guessed success %j', async (receipt) => {
  vi.mocked(api).mockResolvedValueOnce(receipt);
  expect(await joinCommunity(community, viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
});
it('leave exact 204 current own receipt no refresh', async () => {
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await leaveCommunity(community, viewer)).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/communities/${community}/leave`, {
    method: 'POST',
    expectedStatus: 204,
    noRetry: true,
    rejectRedirect: true,
  });
  expect(revalidatePath).not.toHaveBeenCalled();
});
it.each([
  new ApiError(202, undefined, 'unexpected status'),
  new ApiError(404, undefined, 'stale'),
  new ApiError(409, undefined, 'already state'),
  new Error('lost response'),
])('unknown membership outcome no replay', async (error) => {
  vi.mocked(api).mockRejectedValueOnce(error);
  expect(await joinCommunity(community, viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
});
it('owner leave refusal remains real 422, no fake leave', async () => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(
      422,
      { error: { code: 'VALIDATION_FAILED', message: 'Transfer ownership first' } },
      'Unavailable',
    ),
  );
  expect(await leaveCommunity(community, viewer)).toEqual({
    ok: false,
    code: 'VALIDATION_FAILED',
    error: 'Transfer ownership first',
  });
});
it.each([joinCommunity, leaveCommunity])(
  'changed viewer cannot mutate another current account membership',
  async (action) => {
    vi.mocked(api).mockReset().mockResolvedValueOnce({ userId: other });
    expect(await action(community, viewer)).toEqual({ ok: false, code: 'COMMUNITY_SCOPE_CHANGED' });
    expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me', scope);
  },
);
