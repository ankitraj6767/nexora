import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { revalidatePath } from 'next/cache';
import { acceptInvite, declineInvite, withdrawJoinRequest } from './community-actions';
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const uuid = (n: string) => '0191bedb-95c0-7000-8000-00000000000' + n;
const invite = uuid('1'),
  request = uuid('2'),
  viewer = uuid('3'),
  other = uuid('4');
const unknown = { ok: false, code: 'COMMUNITY_DECISION_UNCONFIRMED' };
const exact = { expectedStatus: 204, noRetry: true, rejectRedirect: true };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer });
});
it.each([
  [acceptInvite, invite, `/api/v1/communities/invites/${invite}/accept`, 'POST'],
  [declineInvite, invite, `/api/v1/communities/invites/${invite}/decline`, 'POST'],
  [withdrawJoinRequest, request, `/api/v1/communities/join-requests/${request}`, 'DELETE'],
] as const)(
  'exact 204 own decision receipt with separate routes',
  async (action, id, endpoint, method) => {
    vi.mocked(api).mockResolvedValueOnce(undefined);
    expect(await action(id, viewer)).toEqual({ ok: true });
    expect(api).toHaveBeenNthCalledWith(2, endpoint, { method, ...exact });
    expect(api).toHaveBeenCalledTimes(2);
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);
it.each([
  new ApiError(202, undefined, 'unexpected status'),
  new ApiError(404, undefined, 'not pending'),
  new ApiError(409, undefined, 'opposite terminal'),
  new ApiError(408, undefined, 'timeout'),
  new Error('lost response'),
])('stale/uncertain decision never repeats or claims another terminal result', async (error) => {
  vi.mocked(api).mockRejectedValueOnce(error);
  expect(await declineInvite(invite, viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('definite current ban remains denial', async () => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Unavailable' } }, 'Unavailable'),
  );
  expect(await acceptInvite(invite, viewer)).toEqual({
    ok: false,
    error: 'Unavailable',
    code: 'FORBIDDEN',
  });
});
it.each([acceptInvite, declineInvite, withdrawJoinRequest])(
  'changed account receives no write',
  async (action) => {
    vi.mocked(api).mockReset().mockResolvedValueOnce({ userId: other });
    expect(await action(invite, viewer)).toEqual({ ok: false, code: 'COMMUNITY_SCOPE_CHANGED' });
    expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me', {
      expectedStatus: 200,
      rejectRedirect: true,
    });
  },
);
