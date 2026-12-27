import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  checkedVerificationQueue,
  readVerificationQueue,
  readVerificationPage,
} from './verification-list-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = (n: number) => '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const row = {
  id: id(1),
  pageId: id(2),
  requestedBy: id(3),
  state: 'PENDING',
  createdAt: '2026-12-27T12:00:00.123456Z',
};
const page = {
  id: row.pageId,
  slug: 'synthetic-page',
  name: 'Synthetic page',
  category: 'OTHER',
  state: 'PUBLISHED',
  verified: false,
  followerCount: 0,
};
beforeEach(() => vi.clearAllMocks());
it('exact current pending queue projects only existing identity metadata and preserves native tie order', () => {
  const tied = { ...row, id: id(4), pageId: id(5) };
  const result = checkedVerificationQueue([{ ...row, evidence: 'not shown' }, tied]);
  expect(result).toEqual([row, tied]);
  expect(result?.[0]).not.toHaveProperty('evidence');
  expect(checkedVerificationQueue([tied, row])).toEqual([tied, row]);
  expect(
    checkedVerificationQueue([{ ...row, createdAt: '2026-12-27T13:00:00Z' }, tied]),
  ).toBeNull();
});
it.each([
  { ...row, id: 'bad' },
  { ...row, pageId: 'bad' },
  { ...row, requestedBy: 'bad' },
  { ...row, state: 'APPROVED' },
  { ...row, createdAt: '2026-02-31T12:00:00Z' },
  { ...row, decisionNote: 'unexpected' },
  { ...row, decidedAt: row.createdAt },
])('rejects invalid current pending receipt %s', (raw) =>
  expect(checkedVerificationQueue([raw])).toBeNull(),
);
it('bounded native list, duplicate request or page refused', () => {
  expect(checkedVerificationQueue([row, row])).toBeNull();
  expect(checkedVerificationQueue([row, { ...row, id: id(4) }])).toBeNull();
  expect(
    checkedVerificationQueue(
      Array.from({ length: 51 }, (_, i) => ({ ...row, id: id(10 + i), pageId: id(100 + i) })),
    ),
  ).toBeNull();
  expect(checkedVerificationQueue([])).toEqual([]);
});
it('native exact queue GET and independent exact page route ID, no raw extra fields', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce([row])
    .mockResolvedValueOnce({ ...page, privateMetadata: 'not shown' });
  expect(await readVerificationQueue()).toEqual({ status: 'ok', data: [row] });
  expect(await readVerificationPage(row.pageId)).toEqual({ status: 'ok', data: page });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/admin/page-verifications?limit=50', { expectedStatus: 200, cache: 'no-store' }],
    ['/api/v1/pages/' + row.pageId, { expectedStatus: 200, cache: 'no-store' }],
  ]);
  expect(await readVerificationPage('bad')).toMatchObject({ status: 'error' });
  expect(api).toHaveBeenCalledTimes(2);
});
it('native 403/404/unavailable/malformed distinct, no draft inference', async () => {
  vi.mocked(api)
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'Denied'),
    )
    .mockRejectedValueOnce(
      new ApiError(404, { error: { code: 'NOT_FOUND', message: 'Not found' } }, 'Missing'),
    )
    .mockRejectedValueOnce(new Error('Synthetic outage'))
    .mockResolvedValueOnce({ ...page, id: id(99) })
    .mockResolvedValueOnce([]);
  expect(await readVerificationQueue()).toEqual({ status: 'forbidden' });
  expect(await readVerificationPage(row.pageId)).toEqual({ status: 'not-found' });
  expect(await readVerificationPage(row.pageId)).toMatchObject({ status: 'error' });
  expect(await readVerificationPage(row.pageId)).toMatchObject({ status: 'error' });
  expect(await readVerificationQueue()).toEqual({ status: 'ok', data: [] });
});
