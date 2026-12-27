import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedSelectedAnnouncement, readSelectedAnnouncement } from './detail-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = '00000000-0000-4000-8000-000000000003',
  actor = '00000000-0000-4000-8000-000000000001';
const item = {
  id,
  title: 'Synthetic title',
  body: 'Synthetic body',
  severity: 'INFO',
  target: { platforms: [], countries: [], locales: [] },
  startsAt: '2026-12-27T00:00:00Z',
  status: 'ACTIVE',
  dismissible: true,
  createdBy: actor,
  createdAt: '2026-12-27T00:00:00Z',
  updatedAt: '2026-12-27T00:00:00Z',
  updatedBy: actor,
  dismissals: 0,
};
beforeEach(() => vi.resetAllMocks());
it('exact native selected receipt retains current authorized preview and real count zero', () => {
  expect(checkedSelectedAnnouncement({ ...item, privateFixture: 'omitted' }, id)).toEqual({
    ...item,
    endsAt: undefined,
    withdrawnAt: undefined,
  });
  expect(checkedSelectedAnnouncement({ ...item, dismissals: 50 }, id)?.dismissals).toBe(50);
});
it('wrong route, absent count and invalid lifecycle never authorize preview/editor', () => {
  expect(checkedSelectedAnnouncement({ ...item, id: actor }, id)).toBeNull();
  expect(checkedSelectedAnnouncement({ ...item, dismissals: null }, id)).toBeNull();
  expect(checkedSelectedAnnouncement({ ...item, dismissals: -1 }, id)).toBeNull();
  expect(
    checkedSelectedAnnouncement({ ...item, updatedAt: '2026-02-30T00:00:00Z' }, id),
  ).toBeNull();
  expect(checkedSelectedAnnouncement({ ...item, status: 'ENDED' }, id)).toBeNull();
});
it('native exact200 route, denial/not-found/malformed distinct, invalid id no API read', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(item)
    .mockResolvedValueOnce({ ...item, id: actor })
    .mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'))
    .mockRejectedValueOnce(new ApiError(404, undefined, 'Missing'));
  expect((await readSelectedAnnouncement(id)).status).toBe('ok');
  expect((await readSelectedAnnouncement(id)).status).toBe('error');
  expect((await readSelectedAnnouncement(id)).status).toBe('forbidden');
  expect((await readSelectedAnnouncement(id)).status).toBe('not-found');
  expect((await readSelectedAnnouncement('invalid')).status).toBe('error');
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/admin/announcements/' + id, {
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect(api).toHaveBeenCalledTimes(4);
});
