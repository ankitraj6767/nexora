import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { canonicalCollectionDraft } from '@/lib/saved-collection-name';
import { renameOwnCollection } from './collection-rename-action';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const viewerId = '11111111-1111-4111-8111-111111111111',
  other = '22222222-2222-4222-8222-222222222222',
  from = 'Fixture source',
  to = 'Fixture target';
const old = { name: from, count: 2, isDefault: false },
  target = { name: to, count: 1, isDefault: false },
  neighbor = { name: 'Neighbor', count: 4, isDefault: false };
const scope = { expectedStatus: 200, noRetry: true, rejectRedirect: true },
  input = { viewerId, from, to, mergeConfirmed: false },
  path = '/api/v1/bookmarks/collections';
beforeEach(() => vi.resetAllMocks());
it('native canonical Java trim and case-sensitive name, no default', () => {
  expect(canonicalCollectionDraft('  New & नाम  ')).toBe('New & नाम');
  expect(canonicalCollectionDraft('  ')).toBeNull();
  expect(canonicalCollectionDraft('x'.repeat(61))).toBeNull();
  expect(canonicalCollectionDraft('Label')).not.toBe(canonicalCollectionDraft('label'));
});
it('one exact native200 followed by independent current actor and destination receipt', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewerId })
    .mockResolvedValueOnce([old, neighbor])
    .mockResolvedValueOnce({ moved: 2 })
    .mockResolvedValueOnce({ userId: viewerId })
    .mockResolvedValueOnce([{ ...target, count: 2 }, neighbor]);
  expect(await renameOwnCollection(input)).toEqual({ kind: 'confirmed', to, moved: 2 });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', scope],
    [path, scope],
    [path + '/rename', { method: 'POST', body: { from, to }, ...scope }],
    ['/api/v1/users/me', scope],
    [path, scope],
  ]);
});
it('existing current destination requires explicit merge', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: viewerId }).mockResolvedValueOnce([old, target]);
  expect(await renameOwnCollection(input)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(2);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewerId })
    .mockResolvedValueOnce([old, target])
    .mockResolvedValueOnce({ moved: 2 })
    .mockResolvedValueOnce({ userId: viewerId })
    .mockResolvedValueOnce([{ ...target, count: 3 }]);
  expect(await renameOwnCollection({ ...input, mergeConfirmed: true })).toEqual({
    kind: 'confirmed',
    to,
    moved: 2,
  });
  expect(api).toHaveBeenCalledTimes(5);
});
it.each([
  { ...input, from: '' },
  { ...input, to: '' },
  { ...input, to: from },
  { ...input, to: 'x'.repeat(61) },
  { ...input, to: ' untrimmed ' },
])('invalid selection no mutation %#', async (value) => {
  expect(await renameOwnCollection(value)).toEqual({ kind: 'rejected' });
  expect(api).not.toHaveBeenCalled();
});
it('stale actor and missing current collection no mutation', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await renameOwnCollection(input)).toEqual({ kind: 'retired' });
  expect(api).toHaveBeenCalledOnce();
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValueOnce({ userId: viewerId }).mockResolvedValueOnce([neighbor]);
  expect(await renameOwnCollection(input)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([undefined, { moved: 0 }, { moved: -1 }, { moved: '2' }, { moved: 2147483648 }])(
  'malformed receipt no success/replay %#',
  async (value) => {
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: viewerId })
      .mockResolvedValueOnce([old])
      .mockResolvedValueOnce(value);
    expect(await renameOwnCollection(input)).toEqual({ kind: 'review' });
    expect(api).toHaveBeenCalledTimes(3);
  },
);
it('lost mutation receipt never retries', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewerId })
    .mockResolvedValueOnce([old])
    .mockRejectedValueOnce(new Error('lost'));
  expect(await renameOwnCollection(input)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(3);
});
it.each([[old, { ...target, count: 2 }], [neighbor], [target]].map((value) => ({ value })))(
  'native200 but selected current readback not confirmed %#',
  async ({ value }) => {
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: viewerId })
      .mockResolvedValueOnce([old])
      .mockResolvedValueOnce({ moved: 2 })
      .mockResolvedValueOnce({ userId: viewerId })
      .mockResolvedValueOnce(value);
    expect(await renameOwnCollection(input)).toEqual({ kind: 'review' });
    expect(api).toHaveBeenCalledTimes(5);
  },
);
it('post-write changed owner retires, unavailable actor review only', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewerId })
    .mockResolvedValueOnce([old])
    .mockResolvedValueOnce({ moved: 2 })
    .mockResolvedValueOnce({ userId: other });
  expect(await renameOwnCollection(input)).toEqual({ kind: 'retired' });
  expect(api).toHaveBeenCalledTimes(4);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewerId })
    .mockResolvedValueOnce([old])
    .mockResolvedValueOnce({ moved: 2 })
    .mockRejectedValueOnce(new ApiError(503, undefined, 'fixture'));
  expect(await renameOwnCollection(input)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(4);
});
