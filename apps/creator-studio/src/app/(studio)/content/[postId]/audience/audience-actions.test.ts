import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { readAudiencePost, changeAudience } from './actions';
import { checkedAudiencePost, type StandaloneAudience } from './receipt';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '00000000-0000-4000-8000-000000000001',
  id = '00000000-0000-4000-8000-000000000002',
  other = '00000000-0000-4000-8000-000000000003',
  asset = '00000000-0000-4000-8000-000000000004';
const me = { userId: owner, isSelf: true },
  path = '/api/v1/posts/' + id;
const raw = {
  id,
  authorId: owner,
  isOwn: true,
  viewerCanChangeStandaloneAudience: true,
  state: 'PUBLISHED',
  pendingApproval: false,
  authorPage: null,
  communityId: null,
  originalPost: null,
  archivedAt: null,
  scheduledFor: null,
  communityRemoval: null,
  kind: 'IMAGE',
  body: 'Own text',
  audience: 'FRIENDS',
  media: [{ id: asset, renditions: [{ url: 'https://fixture.invalid/signed' }] }],
  createdAt: '2027-01-01T00:30:00.123456Z',
  editedAt: null,
};
const base = checkedAudiencePost(raw, id, owner)!;
const read = { method: 'GET', expectedStatus: 200, cache: 'no-store' };
beforeEach(() => vi.resetAllMocks());
function current(value: unknown = raw) {
  return vi
    .mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(value)
    .mockResolvedValueOnce(me);
}
it('exact current owner before and after direct native receipt; no signed media projected', async () => {
  current();
  expect(await readAudiencePost(id)).toEqual({ status: 'ready', post: base });
  expect(JSON.stringify(base)).not.toContain('fixture.invalid');
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', read],
    [path, read],
    ['/api/v1/users/me', read],
  ]);
});
it.each([
  { viewerCanChangeStandaloneAudience: undefined },
  { viewerCanChangeStandaloneAudience: false },
  { viewerCanChangeStandaloneAudience: 'true' },
  { authorId: other },
  { id: other },
  { isOwn: false },
  { authorPage: {} },
  { communityId: other },
  { originalPost: {} },
  { state: 'SCHEDULED' },
  { pendingApproval: true },
  { archivedAt: '2027-01-02T00:00:00Z' },
  { audience: 'CUSTOM' },
  { kind: 'SHORT_VIDEO' },
  { kind: 'QUOTE' },
  { media: [{}] },
  { media: [{ id: asset }, { id: asset }] },
])('missing explicit native eligibility or malformed selected receipt %j', async (delta) => {
  current({ ...raw, ...delta });
  expect((await readAudiencePost(id)).status).toBe('unavailable');
  expect(api).toHaveBeenCalledTimes(2);
});
it('owner change before or after read and native denial; never accesses as changed owner', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other, isSelf: true });
  expect((await readAudiencePost(id, owner)).status).toBe('unavailable');
  expect(api).toHaveBeenCalledTimes(1);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(raw)
    .mockResolvedValueOnce({ userId: other, isSelf: true });
  expect((await readAudiencePost(id)).status).toBe('unavailable');
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'));
  expect((await readAudiencePost(id)).status).toBe('denied');
});
it('exact conditional PATCH200 noRetry with requested and expected, then independent read confirms actual narrower native receipt', async () => {
  const effective = { ...raw, audience: 'CLOSE_FRIENDS' };
  current()
    .mockResolvedValueOnce(effective)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(effective)
    .mockResolvedValueOnce(me);
  expect(await changeAudience(base, 'PUBLIC')).toEqual({
    saved: checkedAudiencePost(effective, id, owner),
  });
  expect(api).toHaveBeenNthCalledWith(4, path + '/standalone-audience', {
    method: 'PATCH',
    body: { expectedAudience: 'FRIENDS', audience: 'PUBLIC' },
    expectedStatus: 200,
    noRetry: true,
  });
  expect(api).toHaveBeenCalledTimes(7);
});
it('native ceiling may leave existing audience unchanged; exact effective no-change still confirms', async () => {
  current()
    .mockResolvedValueOnce(raw)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(raw)
    .mockResolvedValueOnce(me);
  expect((await changeAudience(base, 'PUBLIC')).saved?.audience).toBe('FRIENDS');
});
it.each([
  { body: 'Current text' },
  { audience: 'PUBLIC' },
  { media: [] },
  { editedAt: '2027-01-02T00:00:00Z' },
  { viewerCanChangeStandaloneAudience: false },
])('stale current reviewed baseline cannot write %j', async (delta) => {
  current({ ...raw, ...delta });
  expect((await changeAudience(base, 'PRIVATE')).check).toBe(true);
  expect(vi.mocked(api).mock.calls.every(([, opts]) => opts?.method === 'GET')).toBe(true);
});
it('invalid/unchanged selection not submitted', async () => {
  for (const selection of ['CUSTOM', 'FRIENDS', 'UNKNOWN', ''] as const)
    expect((await changeAudience(base, selection as StandaloneAudience)).error).toContain(
      'different',
    );
  expect(api).not.toHaveBeenCalled();
});
it.each([
  { ...raw, audience: 'PUBLIC' },
  { ...raw, audience: 'PRIVATE', body: 'Changed' },
  { ...raw, audience: 'PRIVATE', media: [] },
  { ...raw, audience: 'CUSTOM' },
  { ...raw, audience: 'PRIVATE', viewerCanChangeStandaloneAudience: false },
  new ApiError(409, undefined, 'Conflict'),
  new ApiError(503, undefined, 'Unknown'),
])('mismatched native write or ambiguous transport locks same draft, no replay', async (reply) => {
  const m = current();
  if (reply instanceof Error) m.mockRejectedValueOnce(reply);
  else m.mockResolvedValueOnce(reply);
  const result = await changeAudience(base, 'PRIVATE');
  expect(result.check).toBe(true);
  expect(result.saved).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(4);
});
it('native write receipt exact, durable independent read mismatch never reports success', async () => {
  current()
    .mockResolvedValueOnce({ ...raw, audience: 'PRIVATE' })
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce({ ...raw, audience: 'CLOSE_FRIENDS' })
    .mockResolvedValueOnce(me);
  expect((await changeAudience(base, 'PRIVATE')).check).toBe(true);
  expect(vi.mocked(api).mock.calls.filter(([, opts]) => opts?.method === 'PATCH')).toHaveLength(1);
});
