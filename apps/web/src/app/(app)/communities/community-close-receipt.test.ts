import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { closeCommunity } from './community-actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const viewerId = '11111111-1111-4111-8111-111111111111',
  communityId = '22222222-2222-4222-8222-222222222222',
  other = '33333333-3333-4333-8333-333333333333';
const slug = 'fixture-close',
  scope = { viewerId, communityId, slug };
const view = {
  id: communityId,
  slug,
  ownerId: viewerId,
  viewerRole: 'OWNER',
  viewerBanned: false,
  canRead: true,
  quarantined: false,
};
const path = `/api/v1/communities/${communityId}`,
  read = { expectedStatus: 200, rejectRedirect: true };
beforeEach(() => vi.resetAllMocks());
function preflight(current = view) {
  vi.mocked(api).mockResolvedValueOnce({ userId: viewerId }).mockResolvedValueOnce(current);
}
it.each([false, true])(
  'exact native204 permits current owner closure including quarantine=%s',
  async (quarantined) => {
    preflight({ ...view, quarantined });
    vi.mocked(api).mockResolvedValueOnce(undefined);
    expect(await closeCommunity(scope, slug)).toEqual({ ok: true });
    expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
    expect(api).toHaveBeenNthCalledWith(2, path, read);
    expect(api).toHaveBeenNthCalledWith(3, path, {
      method: 'DELETE',
      expectedStatus: 204,
      rejectRedirect: true,
      noRetry: true,
    });
    expect(api).toHaveBeenCalledTimes(3);
  },
);
it('wrong typed address or malformed scope cannot send any request', async () => {
  expect(await closeCommunity(scope, 'wrong')).toMatchObject({ ok: false });
  expect(await closeCommunity({ ...scope, communityId: 'bad' }, slug)).toEqual({
    ok: false,
    unconfirmed: true,
  });
  expect(api).not.toHaveBeenCalled();
});
it('retired actor never reads or closes original community', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await closeCommunity(scope, slug)).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(1);
});
it.each([
  { id: other },
  { slug: 'another' },
  { ownerId: other },
  { viewerRole: 'MODERATOR' },
  { viewerBanned: true },
  { canRead: false },
])('stale current authority %j never closes', async (patch) => {
  preflight({ ...view, ...patch });
  expect(await closeCommunity(scope, slug)).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  new TypeError('lost'),
  new ApiError(403, undefined, 'Denied'),
  new ApiError(404, undefined, 'Missing'),
  new ApiError(200, undefined, 'Wrong status'),
])('lost/denied native receipt is unknown; one mutation only', async (error) => {
  preflight();
  vi.mocked(api).mockRejectedValueOnce(error);
  expect(await closeCommunity(scope, slug)).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(3);
});
it('definite validation rejection is not a confirmed close', async () => {
  preflight();
  vi.mocked(api).mockRejectedValueOnce(new ApiError(422, undefined, 'Invalid'));
  expect(await closeCommunity(scope, slug)).toEqual({ ok: false, error: 'Invalid' });
});
