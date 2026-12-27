import { expect, it, vi, beforeEach } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  checkedClusters,
  checkedMembers,
  duplicateFilters,
  readClusters,
  readMembers,
  validHash,
} from './duplicate-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const f = { windowHours: 24, minAuthors: 3, simhash: '-9223372036854775808' };
const since = '2026-12-26T12:00:00.123456789Z';
const first = '2026-12-26T12:00:00.123457Z';
const last = '2026-12-27T00:00:00Z';
const cluster = {
  simhash: f.simhash,
  distinctAuthors: 3,
  posts: 4,
  firstSeenAt: first,
  lastSeenAt: last,
};
const clusterPage = { since, windowHours: 24, minAuthors: 3, clusters: [cluster] };
const member = {
  postId: '00000000-0000-4000-8000-000000000001',
  authorId: '00000000-0000-4000-8000-000000000002',
  state: 'PUBLISHED',
  deleted: false,
  createdAt: last,
};
const memberPage = { since, simhash: f.simhash, distinctAuthors: 1, members: [member] };
beforeEach(() => vi.resetAllMocks());
it.each(['0', '-9223372036854775808', '9223372036854775807', '9007199254740993'])(
  'accepts exact decimal identity %s',
  (id) => expect(validHash(id)).toBe(true),
);
it.each([
  '-0',
  '01',
  '+1',
  '9223372036854775808',
  '-9223372036854775809',
  '1e4',
  ' 1',
  '1.0',
  '',
  42,
])('rejects noncanonical decimal identity %s', (id) => expect(validHash(id)).toBe(false));
it('uses defaults only when absent', () => {
  expect(duplicateFilters({})).toEqual({ windowHours: 24, minAuthors: 3, simhash: undefined });
  expect(duplicateFilters({ windowHours: '168', minAuthors: '1000', simhash: f.simhash })).toEqual({
    ...f,
    windowHours: 168,
    minAuthors: 1000,
  });
});
it.each([
  { windowHours: '' },
  { windowHours: '7' },
  { windowHours: '024' },
  { windowHours: ['24', '72'] },
  { minAuthors: '1' },
  { minAuthors: '1001' },
  { minAuthors: '3.0' },
  { simhash: ['1'] },
  { simhash: '' },
])('never broadens invalid filters %j', (raw) => expect(duplicateFilters(raw)).toBeNull());
it('projects bounded exact native metadata only', () => {
  expect(
    checkedClusters({ ...clusterPage, clusters: [{ ...cluster, body: 'withheld synthetic' }] }, f),
  ).toEqual({ since, clusters: [cluster] });
  expect(
    checkedMembers({ ...memberPage, members: [{ ...member, body: 'withheld synthetic' }] }, f),
  ).toEqual({ since, distinctAuthors: 1, members: [member] });
});
it.each([
  { windowHours: 6 },
  { minAuthors: 2 },
  { since: 'invalid' },
  { clusters: [{ ...cluster, distinctAuthors: 2 }] },
  { clusters: [{ ...cluster, posts: 2 }] },
  { clusters: [cluster, cluster] },
  { clusters: [{ ...cluster, firstSeenAt: '2026-12-25T12:00:00Z' }] },
  { clusters: [{ ...cluster, lastSeenAt: '2026-12-25T12:00:00Z' }] },
  { clusters: [cluster, { ...cluster, simhash: '0', distinctAuthors: 4, posts: 4 }] },
  { clusters: Array(51).fill(cluster) },
])('rejects unconfirmed cluster metadata %j', (delta) =>
  expect(checkedClusters({ ...clusterPage, ...delta }, f)).toBeNull(),
);
it.each([
  { simhash: '0' },
  { distinctAuthors: 2 },
  { members: [member, member] },
  { members: [{ ...member, state: 'SCHEDULED' }] },
  { members: [{ ...member, deleted: 'false' }] },
  { members: [{ ...member, postId: 'wrong' }] },
  { members: [{ ...member, createdAt: '2026-12-25T12:00:00Z' }] },
  { members: Array(101).fill(member) },
])('rejects unconfirmed member metadata %j', (delta) =>
  expect(checkedMembers({ ...memberPage, ...delta }, f)).toBeNull(),
);
it('counts distinct returned authors, not inferred cluster totals; valid empty remains empty', () => {
  const second = { ...member, postId: '00000000-0000-4000-8000-000000000000' };
  expect(checkedMembers({ ...memberPage, members: [member, second] }, f)?.distinctAuthors).toBe(1);
  expect(checkedMembers({ ...memberPage, members: [], distinctAuthors: 0 }, f)).toEqual({
    since,
    members: [],
    distinctAuthors: 0,
  });
});
it('requests exact independent native receipts only and retains denied vs malformed', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(clusterPage)
    .mockResolvedValueOnce(memberPage)
    .mockResolvedValueOnce({ ...memberPage, simhash: '0' });
  expect((await readClusters(f)).status).toBe('ok');
  expect((await readMembers(f)).status).toBe('ok');
  expect(api).toHaveBeenNthCalledWith(
    1,
    '/api/v1/moderation/duplicates?windowHours=24&minAuthors=3&limit=50',
    { expectedStatus: 200, cache: 'no-store' },
  );
  expect(api).toHaveBeenNthCalledWith(
    2,
    '/api/v1/moderation/duplicates/-9223372036854775808?windowHours=24&limit=100',
    { expectedStatus: 200, cache: 'no-store' },
  );
  expect((await readMembers(f)).status).toBe('error');
  vi.mocked(api).mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'));
  expect((await readClusters(f)).status).toBe('forbidden');
  expect((await readMembers({ ...f, simhash: '01' })).status).toBe('error');
  expect(api).toHaveBeenCalledTimes(4);
});
