import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '@/lib/api';
import { claimNext } from './actions';

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const caseId = '00000000-0000-4000-8000-000000000001';
const lockToken = '00000000-0000-4000-8000-000000000002';
const queue = 'GENERAL';
const path = '/api/v1/moderation/queues/GENERAL/claim';
const receipt = {
  detail: { summary: { caseId, queueName: queue, status: 'IN_REVIEW' }, assignedToYou: true },
  lockToken,
  lockExpiresAt: new Date(Date.now() + 600_000).toISOString(),
};

beforeEach(() => vi.resetAllMocks());

describe('claim receipt', () => {
  it('exposes only the scoped confirmed lock receipt', async () => {
    vi.mocked(api).mockResolvedValueOnce(receipt);
    expect(await claimNext(queue)).toEqual({ claimed: { caseId, lockToken } });
    expect(api).toHaveBeenCalledExactlyOnceWith(path, {
      method: 'POST',
      expectedStatuses: [200, 204],
    });
  });
  it('means empty only for the actual no-content seam', async () => {
    vi.mocked(api).mockResolvedValueOnce(undefined);
    expect(await claimNext(queue)).toEqual({ nothingToClaim: true });
  });
  it.each([
    null,
    {},
    { ...receipt, lockToken: 'wrong' },
    { ...receipt, lockExpiresAt: 'bad' },
    { ...receipt, lockExpiresAt: '2020-01-01T00:00:00Z' },
    { ...receipt, detail: { ...receipt.detail, assignedToYou: false } },
    {
      ...receipt,
      detail: { ...receipt.detail, summary: { ...receipt.detail.summary, queueName: 'OTHER' } },
    },
    {
      ...receipt,
      detail: { ...receipt.detail, summary: { ...receipt.detail.summary, status: 'OPEN' } },
    },
    {
      ...receipt,
      detail: { ...receipt.detail, summary: { ...receipt.detail.summary, caseId: '../wrong' } },
    },
  ])('requires reconciliation for a contradictory receipt (%j)', async (value) => {
    vi.mocked(api).mockResolvedValueOnce(value);
    expect(await claimNext(queue)).toMatchObject({ checkClaim: true });
    expect(api).toHaveBeenCalledTimes(1);
  });
  it.each([
    new TypeError('offline'),
    new ApiError(200, undefined, 'Malformed'),
    new ApiError(503, undefined, 'Unavailable'),
  ])('does not replay an uncertain claim (%s)', async (error) => {
    vi.mocked(api).mockRejectedValueOnce(error);
    const result = await claimNext(queue);
    expect(result.checkClaim).toBe(true);
    expect(result.nothingToClaim).toBeUndefined();
    expect(api).toHaveBeenCalledTimes(1);
  });
  it('preserves a definite permission refusal', async () => {
    vi.mocked(api).mockRejectedValueOnce(new ApiError(403, undefined, 'Forbidden'));
    expect(await claimNext(queue)).toEqual({ error: 'Forbidden' });
  });
});
