import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import type { DataRequest } from '@/lib/types';
import { cancelDataRequest, expediteDataRequest, rerunDataRequest } from './actions';

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = '00000000-0000-4000-8000-000000000001';
const userId = '00000000-0000-4000-8000-000000000002';
const other = '00000000-0000-4000-8000-000000000003';
const createdAt = '2026-12-01T00:00:00Z';
const exportRequest: DataRequest = {
  id,
  userId,
  createdAt,
  type: 'EXPORT',
  status: 'VERIFIED',
  exportAvailable: false,
  canCancel: true,
  canExpedite: false,
  canRerun: false,
};
const cancelled = { ...exportRequest, status: 'CANCELLED', canCancel: false };
const deletion: DataRequest = {
  ...exportRequest,
  type: 'DELETION',
  canCancel: false,
  canExpedite: true,
  graceEndsAt: '2026-12-31T00:00:00Z',
};
const expedited = { ...deletion, graceEndsAt: '2026-12-25T00:00:00Z', canExpedite: false };
const stalled: DataRequest = {
  ...exportRequest,
  status: 'IN_PROGRESS',
  canCancel: false,
  canRerun: true,
  startedAt: '2026-12-02T00:00:00Z',
  failureReason: 'Synthetic failure',
};
const queued = {
  ...stalled,
  status: 'VERIFIED',
  canCancel: true,
  canRerun: false,
  startedAt: null,
  failureReason: null,
};
const note = 'Synthetic verified account holder request';
const base = `/api/v1/admin/data-requests/${id}`;
const read = { method: 'GET', cache: 'no-store', expectedStatus: 200 };
beforeEach(() => vi.resetAllMocks());

it.each([
  [cancelDataRequest, exportRequest, cancelled, 'cancel', 'Cancelled'],
  [expediteDataRequest, deletion, expedited, 'expedite', 'Grace period ended'],
  [rerunDataRequest, stalled, queued, 'rerun', 'Queued again'],
] as const)(
  'checks exact lifecycle and write receipt: %s',
  async (action, before, after, verb, success) => {
    vi.mocked(api).mockResolvedValueOnce(before).mockResolvedValueOnce(after);
    const result = await action(before, ` ${note} `);
    expect(result.request).toEqual(after);
    expect(result.success).toContain(success);
    expect(vi.mocked(api).mock.calls).toEqual([
      [base, read],
      [`${base}/${verb}`, { method: 'POST', justification: note, expectedStatus: 200 }],
    ]);
  },
);

it.each([
  { ...exportRequest, id: other },
  { ...exportRequest, userId: other },
  { ...exportRequest, type: 'DELETION' },
  { ...exportRequest, createdAt: '2026-12-02T00:00:00Z' },
  { ...exportRequest, status: 'IN_PROGRESS' },
  { ...exportRequest, canCancel: false },
  { ...exportRequest, startedAt: '2026-12-03T00:00:00Z' },
  null,
])('rejects stale, malformed, or different preflight without writing %j', async (candidate) => {
  vi.mocked(api).mockResolvedValueOnce(candidate);
  const result = await cancelDataRequest(exportRequest, note);
  expect(result.check).toBe(true);
  expect(result.error).toContain('No action was attempted');
  expect(api).toHaveBeenCalledTimes(1);
});
it.each([
  { ...cancelled, userId: other },
  { ...cancelled, status: 'VERIFIED' },
  { ...cancelled, id: other },
  { ...cancelled, canCancel: true },
  { ...cancelled, exportAvailable: true },
  null,
])('does not claim inaccurate cancel receipt %j', async (receipt) => {
  vi.mocked(api).mockResolvedValueOnce(exportRequest).mockResolvedValueOnce(receipt);
  const result = await cancelDataRequest(exportRequest, note);
  expect(result.check).toBe(true);
  expect(result.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(2);
});
it('never permits staff cancellation of a deletion or malformed justification', async () => {
  expect((await cancelDataRequest({ ...deletion, canCancel: true }, note)).error).toBeTruthy();
  expect((await cancelDataRequest(exportRequest, 'short')).error).toBeTruthy();
  expect(api).not.toHaveBeenCalled();
});
it.each([
  { ...expedited, graceEndsAt: deletion.graceEndsAt },
  { ...expedited, graceEndsAt: '2027-01-01T00:00:00Z' },
  { ...expedited, canExpedite: true },
  { ...expedited, status: 'COMPLETED' },
  { ...expedited, userId: other },
])('does not claim an unconfirmed expedite receipt %j', async (receipt) => {
  vi.mocked(api).mockResolvedValueOnce(deletion).mockResolvedValueOnce(receipt);
  expect((await expediteDataRequest(deletion, note)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  { ...queued, startedAt: stalled.startedAt },
  { ...queued, failureReason: stalled.failureReason },
  { ...queued, status: 'IN_PROGRESS' },
  { ...queued, canRerun: true },
])('does not claim unconfirmed rerun %j', async (receipt) => {
  vi.mocked(api).mockResolvedValueOnce(stalled).mockResolvedValueOnce(receipt);
  expect((await rerunDataRequest(stalled, note)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
});
it('keeps fresh second-factor refusal for authorized step-up, then revalidates current state', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(deletion)
    .mockRejectedValueOnce(
      new ApiError(
        403,
        { error: { code: 'STEP_UP_REQUIRED', message: 'Confirm your identity' } },
        'fixture',
      ),
    );
  const result = await expediteDataRequest(deletion, note);
  expect(result.needsStepUp).toBe(true);
  expect(result.success).toBeUndefined();
  vi.mocked(api).mockResolvedValueOnce({ ...deletion, graceEndsAt: '2027-01-01T00:00:00Z' });
  expect((await expediteDataRequest(deletion, note)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(3);
});
it.each([404, 408, 409, 503])('does not retry an uncertain write status %i', async (status) => {
  vi.mocked(api)
    .mockResolvedValueOnce(exportRequest)
    .mockRejectedValueOnce(
      new ApiError(status, { error: { code: 'TEST', message: 'Synthetic failure' } }, 'fixture'),
    );
  expect((await cancelDataRequest(exportRequest, note)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
});
it('does not retry a transport failure', async () => {
  vi.mocked(api).mockResolvedValueOnce(stalled).mockRejectedValueOnce(Error('transport'));
  expect((await rerunDataRequest(stalled, note)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
});

it('deletion rerun preserves original start time and never claims restored cancellation', async () => {
  const before = { ...stalled, type: 'DELETION' as const, graceEndsAt: '2026-12-01T00:00:00Z' };
  const after = { ...before, status: 'VERIFIED', canRerun: false, failureReason: null };
  vi.mocked(api).mockResolvedValueOnce(before).mockResolvedValueOnce(after);
  expect((await rerunDataRequest(before, note)).request).toEqual(after);
  vi.mocked(api)
    .mockResolvedValueOnce(before)
    .mockResolvedValueOnce({ ...after, startedAt: null });
  expect((await rerunDataRequest(before, note)).check).toBe(true);
  vi.mocked(api)
    .mockResolvedValueOnce(before)
    .mockResolvedValueOnce({ ...after, canCancel: true });
  expect((await rerunDataRequest(before, note)).check).toBe(true);
});
it('failed deletion that never started can rerun without inventing a start time', async () => {
  const before = {
    ...deletion,
    status: 'REJECTED' as const,
    canExpedite: false,
    canRerun: true,
    failureReason: 'Synthetic failure',
  };
  const after = {
    ...before,
    status: 'VERIFIED',
    canRerun: false,
    canExpedite: true,
    failureReason: null,
  };
  vi.mocked(api).mockResolvedValueOnce(before).mockResolvedValueOnce(after);
  expect((await rerunDataRequest(before, note)).request).toEqual(after);
});
