import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '@/lib/api';
import { confirmDecision } from './actions';

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const decisionId = '00000000-0000-4000-8000-000000000001';
beforeEach(() => vi.resetAllMocks());

describe('independent confirmation receipt', () => {
  it('records the accepted confirmation without claiming it is irreversible or naming the confirmer', async () => {
    vi.mocked(api).mockResolvedValueOnce(undefined);
    const result = await confirmDecision(decisionId);
    expect(api).toHaveBeenCalledExactlyOnceWith(
      `/api/v1/moderation/decisions/${decisionId}/confirm`,
      { method: 'POST', expectedStatus: 204 },
    );
    expect(result.success).toContain('approved for enforcement');
    expect(result.success).toContain('an appeal may still reverse it');
    expect(result.success).not.toContain('final');
  });

  it('does not claim confirmation when the original was reversed in the meantime', async () => {
    vi.mocked(api).mockRejectedValueOnce(
      new ApiError(
        409,
        { error: { code: 'CONFLICT', message: 'This decision was reversed on appeal.' } },
        '',
      ),
    );
    expect(await confirmDecision(decisionId)).toEqual({
      code: 'CONFLICT',
      error: 'This decision was reversed on appeal.',
    });
  });

  it('rejects an invalid decision reference without another write', async () => {
    expect((await confirmDecision('invalid')).error).toBeTruthy();
    expect(api).not.toHaveBeenCalled();
  });
  it.each([
    new TypeError('Lost connection'),
    new ApiError(200, undefined, 'Unexpected success'),
    new ApiError(408, undefined, 'Uncertain timeout'),
    new ApiError(503, undefined, 'Unavailable'),
  ])('never reports or retries an uncertain approval (%s)', async (error) => {
    vi.mocked(api).mockRejectedValueOnce(error);
    const result = await confirmDecision(decisionId);
    expect(result.actionUnconfirmed).toBe(true);
    expect(result.success).toBeUndefined();
    expect(api).toHaveBeenCalledOnce();
  });
});
