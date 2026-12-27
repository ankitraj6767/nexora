import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { GET } from './route';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '11111111-1111-4111-8111-111111111111';
const peerId = '22222222-2222-4222-8222-222222222222';
const conversationId = '33333333-3333-4333-8333-333333333333';
const scope = { owner, peerId, conversationId };
const native = {
  id: conversationId,
  type: 'DIRECT',
  readOnly: false,
  ownRole: 'MEMBER',
  participants: [
    { userId: owner, left: false, admin: false, handle: 'fixture.owner' },
    { userId: peerId, left: false, admin: false, handle: 'fixture.peer' },
  ],
};
const req = (query = new URLSearchParams(scope).toString()) =>
  new Request('https://fixture.invalid/api/messages/presence?' + query);
const opts = { expectedStatus: 200, noRetry: true, rejectRedirect: true };
beforeEach(() => vi.resetAllMocks());
it('fresh exact actor+native selected direct pair then exactly one scoped presence read; no-store safe reshaped signal', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(native)
    .mockResolvedValueOnce({
      [peerId]: { online: false, visible: false, lastSeen: '2026-01-01T00:00:00Z' },
    });
  const response = await GET(req());
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(response.headers.get('Vary')).toBe('Cookie');
  expect(await response.json()).toEqual({ scope, signal: { lastSeen: '2026-01-01T00:00:00Z' } });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', opts],
    ['/api/v1/conversations/' + conversationId, opts],
    ['/api/v1/presence/query', { ...opts, method: 'POST', body: { userIds: [peerId] } }],
  ]);
});
it('wrong own actor blocks any conversation or presence read, malformed repeated scope no native call', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: peerId });
  expect((await GET(req())).status).toBe(403);
  expect(api).toHaveBeenCalledOnce();
  vi.resetAllMocks();
  expect((await GET(req(new URLSearchParams(scope).toString() + '&peerId=' + owner))).status).toBe(
    400,
  );
  expect(api).not.toHaveBeenCalled();
});
it.each([
  { ...native, readOnly: true },
  { ...native, type: 'GROUP' },
  { ...native, request: { incoming: true, state: 'PENDING' } },
])('changed/withheld current pair prevents any presence read %#', async (row) => {
  vi.mocked(api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce(row);
  expect((await GET(req())).status).toBe(404);
  expect(api).toHaveBeenCalledTimes(2);
});
it('native unknown activity returns no signal independent of online authorization; malformed or denied response withheld', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(native)
    .mockResolvedValueOnce({ [peerId]: { online: false, visible: true } });
  expect(await (await GET(req())).json()).toEqual({ scope, signal: null });
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(native)
    .mockResolvedValueOnce({});
  expect((await GET(req())).status).toBe(503);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockRejectedValueOnce(new ApiError(404, undefined, 'fixture'));
  expect((await GET(req())).status).toBe(404);
  expect(api).toHaveBeenCalledTimes(2);
});

it('cross-site request cannot cause scoped native presence read', async () => {
  const crossSite = new Request(req().url, { headers: { 'Sec-Fetch-Site': 'cross-site' } });
  expect((await GET(crossSite)).status).toBe(403);
  expect(api).not.toHaveBeenCalled();
});
