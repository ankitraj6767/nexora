import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedRequestList, readRequestList } from './request-list-read';
import { eligible } from './request-receipt';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const subject = '00000000-0000-4000-8000-000000000002';
const other = '00000000-0000-4000-8000-000000000003';
const id = (n: number) => '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const at = '2026-12-27T12:00:00.123456789Z';
const row = {
  id: id(99),
  userId: subject,
  type: 'EXPORT',
  status: 'VERIFIED',
  createdAt: at,
  canCancel: true,
  canExpedite: false,
  canRerun: false,
  exportAvailable: false,
};
const page = (items: unknown[], nextCursor: string | null = null) => ({
  items,
  nextCursor,
  totalCount: null,
});
const filters = { type: 'EXPORT', status: 'VERIFIED', userId: subject };
beforeEach(() => vi.clearAllMocks());
it('exact selected lifecycle-only metadata, no extra payload or exported object key', () => {
  const result = checkedRequestList(
    page([{ ...row, exportObjectKey: 'not displayed', archive: 'not displayed' }]),
    filters,
  );
  expect(result).toEqual({ items: [row], nextCursor: null });
  expect(result?.items[0]).not.toHaveProperty('exportObjectKey');
  expect(result?.items[0]).not.toHaveProperty('archive');
});
it('native millisecond ties are ordered by UUID, not by extra timestamp precision', () => {
  const older = { ...row, id: id(98), createdAt: '2026-12-27T12:00:00.123999999Z' };
  expect(checkedRequestList(page([row, older]), filters)).not.toBeNull();
  expect(checkedRequestList(page([older, row]), filters)).toBeNull();
  expect(checkedRequestList(page([row, row]), filters)).toBeNull();
  expect(
    checkedRequestList(
      page(Array.from({ length: 51 }, (_, i) => ({ ...row, id: id(99 - i) }))),
      filters,
    ),
  ).toBeNull();
});
it.each([
  { ...row, userId: other },
  { ...row, type: 'RESTRICTION' },
  { ...row, status: 'RECEIVED' },
  { ...row, createdAt: '2026-02-31T12:00:00Z' },
  { ...row, startedAt: '2026-12-26T12:00:00Z' },
  { ...row, canCancel: false },
  { ...row, canExpedite: true },
  { ...row, canRerun: true },
  { ...row, exportAvailable: true },
  { ...row, failureReason: 'x'.repeat(501) },
])('rejects wrong native selected lifecycle row %s', (raw) =>
  expect(checkedRequestList(page([raw]), filters)).toBeNull(),
);
it('actual native flags remain server-determined; UI never invents actions or deletion cancellation', () => {
  const deletion = {
    ...row,
    type: 'DELETION',
    canCancel: false,
    canExpedite: true,
    graceEndsAt: '2027-01-26T12:00:00Z',
  };
  const checked = checkedRequestList(page([deletion]), {})?.items[0];
  expect(checked).toMatchObject({ canCancel: false, canExpedite: true });
  expect(checked && eligible(checked, 'cancel')).toBe(false);
  expect(checked && eligible(checked, 'expedite')).toBe(true);
  const requeued = { ...deletion, canExpedite: false, startedAt: '2026-12-27T12:10:00Z' };
  const reread = checkedRequestList(page([requeued]), {})?.items[0];
  expect(reread).toMatchObject({ canCancel: false, startedAt: requeued.startedAt });
  expect(reread && eligible(reread, 'cancel')).toBe(false);
  const correction = checkedRequestList(page([{ ...row, type: 'CORRECTION' }]), {})?.items[0];
  expect(correction?.canCancel).toBe(true); // native non-deletion status flag, existing staff action stays export-only
  expect(correction && eligible(correction, 'cancel')).toBe(false);
  expect(
    checkedRequestList(
      page([{ ...row, status: 'REJECTED', canCancel: false, canRerun: true }]),
      {},
    ),
  ).not.toBeNull();
  expect(
    checkedRequestList(
      page([
        {
          ...row,
          status: 'IN_PROGRESS',
          canCancel: false,
          canRerun: false,
          startedAt: '2026-12-27T12:10:00Z',
        },
      ]),
      {},
    ),
  ).not.toBeNull();
});
it('genuine opaque empty continuation kept, cyclic or invalid page and fabricated count refused', () => {
  expect(checkedRequestList(page([], 'next_123'), {}, 'prior_123')).toEqual({
    items: [],
    nextCursor: 'next_123',
  });
  expect(checkedRequestList(page([], 'prior_123'), {}, 'prior_123')).toBeNull();
  expect(checkedRequestList(page([], 'bad!'), {})).toBeNull();
  expect(checkedRequestList({ ...page([]), totalCount: 100 }, {})).toBeNull();
});
it('exact native200 private metadata filters and cursor, invalid local input never broadens', async () => {
  for (const f of [
    { ...filters, type: 'OTHER' },
    { ...filters, status: 'OTHER' },
    { ...filters, userId: 'not-id' },
  ])
    expect(await readRequestList(f)).toMatchObject({ status: 'error' });
  expect(await readRequestList(filters, 'bad!')).toMatchObject({ status: 'error' });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce(page([row], 'next_123'));
  expect(await readRequestList(filters, 'prior_123')).toMatchObject({ status: 'ok' });
  const [path, opts] = vi.mocked(api).mock.calls[0] ?? [];
  const url = new URL(path ?? '', 'http://localhost');
  expect(url.pathname).toBe('/api/v1/admin/data-requests');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    ...filters,
    limit: '50',
    cursor: 'prior_123',
  });
  expect(opts).toEqual({ expectedStatus: 200, cache: 'no-store' });
});
it('native refusal, failed read and malformed result independent of true empty', async () => {
  vi.mocked(api)
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'Denied'),
    )
    .mockRejectedValueOnce(new Error('synthetic unavailable'))
    .mockResolvedValueOnce({ items: [] })
    .mockResolvedValueOnce(page([]));
  expect(await readRequestList({})).toEqual({ status: 'forbidden' });
  expect(await readRequestList({})).toMatchObject({ status: 'error' });
  expect(await readRequestList({})).toMatchObject({ status: 'error' });
  expect(await readRequestList({})).toEqual({
    status: 'ok',
    data: { items: [], nextCursor: null },
  });
});
