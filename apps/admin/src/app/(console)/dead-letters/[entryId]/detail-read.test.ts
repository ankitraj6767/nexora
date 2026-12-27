import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedSelectedDeadLetter, readSelectedDeadLetter } from './detail-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = '00000000-0000-4000-8000-000000000003',
  actor = '00000000-0000-4000-8000-000000000001';
const entry = {
  id,
  originalEventId: '00000000-0000-4000-8000-000000000002',
  eventType: 'SyntheticEvent',
  aggregateType: 'SYNTHETIC',
  aggregateId: '00000000-0000-4000-8000-000000000004',
  attempts: 1,
  createdAt: '2026-12-27T00:00:00Z',
};
const payload = { synthetic: 'already authorized fixture' };
const detail = {
  entry,
  payload,
  outboxRowExists: true,
  outboxPublished: false,
  outboxAttempts: 0,
  replayable: true,
};
beforeEach(() => vi.resetAllMocks());
it('retains only exact existing authorized payload and whitelisted metadata', () => {
  expect(
    checkedSelectedDeadLetter(
      { ...detail, entry: { ...entry, privateFixture: 'omitted' }, privateFixture: 'omitted' },
      id,
    ),
  ).toEqual(detail);
});
it('exact independently resolved entry is never replayable, existing missing outbox valid', () => {
  const resolved = { ...entry, resolvedAt: '2026-12-27T00:00:01Z', resolvedBy: actor };
  expect(
    checkedSelectedDeadLetter({ ...detail, entry: resolved, replayable: false }, id),
  ).not.toBeNull();
  expect(checkedSelectedDeadLetter({ ...detail, entry: resolved }, id)).toBeNull();
  expect(
    checkedSelectedDeadLetter(
      { ...detail, outboxRowExists: false, outboxAttempts: null, replayable: false },
      id,
    ),
  ).toEqual({ ...detail, outboxRowExists: false, outboxAttempts: undefined, replayable: false });
});
it.each([
  { entry: { ...entry, id: actor } },
  { entry: { ...entry, resolvedAt: '2026-12-27T00:00:01Z' } },
  { outboxRowExists: false },
  { outboxPublished: true },
  { outboxAttempts: -1 },
  { outboxAttempts: 32768 },
  { replayable: false },
  { outboxAttempts: null },
])('rejects inconsistent current target and control flags %j', (delta) =>
  expect(checkedSelectedDeadLetter({ ...detail, ...delta }, id)).toBeNull(),
);
it('exact native selected read, native403/404 and malformed distinct, invalid id no read', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(detail)
    .mockResolvedValueOnce({ ...detail, entry: { ...entry, id: actor } })
    .mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'))
    .mockRejectedValueOnce(new ApiError(404, undefined, 'Missing'));
  expect((await readSelectedDeadLetter(id)).status).toBe('ok');
  expect((await readSelectedDeadLetter(id)).status).toBe('error');
  expect((await readSelectedDeadLetter(id)).status).toBe('forbidden');
  expect((await readSelectedDeadLetter(id)).status).toBe('not-found');
  expect((await readSelectedDeadLetter('invalid')).status).toBe('error');
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/admin/dead-letters/' + id, {
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect(api).toHaveBeenCalledTimes(4);
});
