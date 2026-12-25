import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { readCommunityInviteTray } from './invite-tray';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const uuid = (n: string) => '0191bedb-95c0-7000-8000-00000000000' + n;
const viewer = uuid('1'),
  community = uuid('2'),
  inviter = uuid('3');
const incoming = {
  id: uuid('4'),
  communityId: community,
  communitySlug: 'private-community',
  communityName: 'Authorized private invitation',
  communityVisibility: 'PRIVATE',
  communityMemberCount: 1,
  inviterId: inviter,
  inviterHandle: 'inviter',
  state: 'PENDING',
  createdAt: '2026-12-25T12:00:00Z',
};
const outgoing = {
  id: uuid('5'),
  communityId: community,
  userId: viewer,
  state: 'PENDING',
  message: 'Own request message',
  createdAt: '2026-12-25T12:00:00Z',
};
beforeEach(() => vi.resetAllMocks());
it('incoming bounded-scan 503 does not erase confirmed own outgoing requests or pretend empty', async () => {
  vi.mocked(api)
    .mockRejectedValueOnce(new ApiError(503, undefined, 'Unavailable'))
    .mockResolvedValueOnce([outgoing])
    .mockResolvedValueOnce({ userId: viewer });
  expect(await readCommunityInviteTray()).toEqual({
    invites: null,
    requests: [outgoing],
    viewerId: viewer,
  });
  expect(api).toHaveBeenCalledTimes(3);
});
it('outgoing unavailable does not erase a legitimate private invitation', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce([incoming])
    .mockRejectedValueOnce(new Error('Unavailable'))
    .mockResolvedValueOnce({ userId: viewer });
  expect(await readCommunityInviteTray()).toEqual({
    invites: [incoming],
    requests: null,
    viewerId: viewer,
  });
});
it.each(
  [
    [{ ...incoming, state: 'DECLINED' }],
    [{ ...incoming, communityName: null }],
    [incoming, incoming],
    {},
  ].map((value) => [value]),
)(
  'malformed/terminal/duplicate inbound read is unavailable, not partial or empty',
  async (value) => {
    vi.mocked(api)
      .mockResolvedValueOnce(value)
      .mockResolvedValueOnce([outgoing])
      .mockResolvedValueOnce({ userId: viewer });
    expect(await readCommunityInviteTray()).toEqual({
      invites: null,
      requests: [outgoing],
      viewerId: viewer,
    });
  },
);
it('wrong outgoing viewer data is never displayed', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce([incoming])
    .mockResolvedValueOnce([{ ...outgoing, userId: inviter }])
    .mockResolvedValueOnce({ userId: viewer });
  expect(await readCommunityInviteTray()).toEqual({
    invites: [incoming],
    requests: null,
    viewerId: viewer,
  });
});
it('missing current viewer no outgoing controls or data; incoming authenticated read may still display', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce([incoming])
    .mockResolvedValueOnce([outgoing])
    .mockResolvedValueOnce({});
  expect(await readCommunityInviteTray()).toEqual({
    invites: [incoming],
    requests: null,
    viewerId: null,
  });
});
it('only exact empty authenticated arrays are confirmed empty', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce({ userId: viewer });
  expect(await readCommunityInviteTray()).toEqual({ invites: [], requests: [], viewerId: viewer });
});
