import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { readEditableEvent, updateEventText } from './actions';
import { checkedEvent, textPatch } from './receipt';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '00000000-0000-4000-8000-000000000001',
  id = '00000000-0000-4000-8000-000000000002',
  other = '00000000-0000-4000-8000-000000000003';
const raw = {
  id,
  hostId: owner,
  title: 'Original title',
  description: 'Original description',
  state: 'SCHEDULED',
  canManage: true,
  visibility: 'PRIVATE',
  online: false,
  onlineUrl: null,
  locationName: 'A place',
  locationLat: null,
  locationLon: null,
  startsAt: '2027-01-03T00:30:00.123456Z',
  endsAt: '2027-01-03T01:30:00Z',
  createdAt: '2027-01-01T00:00:00Z',
  timezone: 'UTC',
  communityId: null,
  pageId: null,
  coverMediaId: null,
  cancelReason: null,
};
const base = checkedEvent(raw, id, owner)!;
const me = { userId: owner, isSelf: true },
  path = '/api/v1/events/' + id;
const read = { method: 'GET', expectedStatus: 200, cache: 'no-store' };
beforeEach(() => vi.resetAllMocks());
function current(value: unknown = raw) {
  return vi
    .mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(value)
    .mockResolvedValueOnce(me);
}
it('reads exact native owner detail, with current actor both before and after', async () => {
  current();
  expect(await readEditableEvent(id)).toEqual({ status: 'ready', event: base });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', read],
    [path, read],
    ['/api/v1/users/me', read],
  ]);
});
it.each([
  { hostId: other },
  { id: other },
  { state: 'COMPLETED' },
  { state: 'CANCELLED' },
  { canManage: false },
  { communityId: other },
  { pageId: other },
  { online: true },
  { onlineUrl: 'https://example.test' },
  { locationLat: 1 },
  { visibility: 'COMMUNITY' },
  { startsAt: 'bad' },
  { description: 123 },
])('declines unsupported or invalid detail %j', async (patch) => {
  current({ ...raw, ...patch });
  expect(await readEditableEvent(id)).toEqual({ status: 'unavailable' });
  expect(api).toHaveBeenCalledTimes(2);
});
it('current actor changes before or after exact detail', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other, isSelf: true });
  expect((await readEditableEvent(id, owner)).status).toBe('unavailable');
  expect(api).toHaveBeenCalledTimes(1);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(raw)
    .mockResolvedValueOnce({ userId: other, isSelf: true });
  expect((await readEditableEvent(id)).status).toBe('unavailable');
  expect(api).toHaveBeenCalledTimes(3);
});
it('sparse exact PATCH title only, independent actor/detail read confirms native receipt', async () => {
  const updated = { ...raw, title: 'New title' };
  current()
    .mockResolvedValueOnce(updated)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(updated)
    .mockResolvedValueOnce(me);
  const result = await updateEventText(base, { ...base, title: ' New title ' });
  expect(result.saved).toEqual(checkedEvent(updated, id, owner));
  expect(api).toHaveBeenNthCalledWith(4, path, {
    method: 'PATCH',
    body: { title: 'New title' },
    expectedStatus: 200,
    noRetry: true,
  });
  expect(api).toHaveBeenCalledTimes(7);
});
it('explicit clear description accepts native null; Java trim-only title compatibility', async () => {
  const updated = { ...raw, description: null };
  current()
    .mockResolvedValueOnce(updated)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(updated)
    .mockResolvedValueOnce(me);
  expect((await updateEventText(base, { ...base, description: ' \t ' })).saved?.description).toBe(
    '',
  );
  expect(api).toHaveBeenNthCalledWith(4, path, {
    method: 'PATCH',
    body: { description: '' },
    expectedStatus: 200,
    noRetry: true,
  });
  expect(textPatch(base, { ...base, title: '\u2000\u3000' })).toEqual({ title: '\u2000\u3000' });
  expect(textPatch(base, { ...base, title: '\t ' })).toBeNull();
  expect(textPatch(base, { ...base, title: '😀'.repeat(81) })).toBeNull();
  expect(textPatch(base, { ...base, description: 'x'.repeat(5001) })).toBeNull();
});
it.each([
  { title: 'Other title' },
  { description: 'Other text' },
  { visibility: 'PUBLIC' },
  { startsAt: '2027-01-04T00:30:00Z' },
  { endsAt: '2027-01-05T00:30:00Z' },
  { timezone: 'Asia/Kolkata' },
  { locationName: 'Other place' },
  { coverMediaId: other },
  { state: 'CANCELLED' },
])('stale baseline refuses mutation %j', async (delta) => {
  current({ ...raw, ...delta });
  expect((await updateEventText(base, { ...base, title: 'New' })).check).toBe(true);
  expect(vi.mocked(api).mock.calls.every(([, opts]) => opts?.method === 'GET')).toBe(true);
});
it('no-op never writes and invalid draft never reads', async () => {
  current();
  expect((await updateEventText(base, base)).error).toContain('No text changes');
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  expect((await updateEventText(base, { ...base, title: '' })).error).toContain('valid title');
  expect(api).not.toHaveBeenCalled();
});
it.each([
  { ...raw, title: 'Wrong' },
  { ...raw, title: 'New', visibility: 'PUBLIC' },
  { ...raw, title: 'New', hostId: other },
  new ApiError(503, undefined, 'Unavailable'),
])('uncertain mutation locks draft and never replays', async (receipt) => {
  const m = current();
  if (receipt instanceof Error) m.mockRejectedValueOnce(receipt);
  else m.mockResolvedValueOnce(receipt);
  const result = await updateEventText(base, { ...base, title: 'New' });
  expect(result.check).toBe(true);
  expect(result.saved).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(4);
});
it('confirmed transport receipt but durable independent content changed: unknown not success; only one PATCH', async () => {
  current()
    .mockResolvedValueOnce({ ...raw, title: 'New' })
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(raw)
    .mockResolvedValueOnce(me);
  expect((await updateEventText(base, { ...base, title: 'New' })).check).toBe(true);
  expect(vi.mocked(api).mock.calls.filter(([, opts]) => opts?.method === 'PATCH')).toHaveLength(1);
});
