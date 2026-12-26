import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '@/lib/api';
import { escalateCase } from './actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const caseId = '00000000-0000-4000-8000-000000000001';
beforeEach(() => vi.resetAllMocks());

describe('escalation ownership transition', () => {
  it('submits a valid escalation note once and acknowledges the released claim', async () => {
    vi.mocked(api).mockResolvedValueOnce(undefined);
    const result = await escalateCase(caseId, ' Synthetic routing note. ');
    expect(api).toHaveBeenCalledExactlyOnceWith(`/api/v1/moderation/cases/${caseId}/escalate`, {
      method: 'POST',
      expectedStatus: 204,
      body: { note: 'Synthetic routing note.' },
    });
    expect(result.success).toContain('Escalated');
    expect(result.checkClaim).toBeUndefined();
  });

  it.each(['CASE_LOCKED', 'CASE_NOT_ASSIGNED', 'CASE_NOT_FOUND'])(
    'requires a fresh claim check after a terminal/stale owner refusal (%s)',
    async (code) => {
      vi.mocked(api).mockRejectedValueOnce(
        new ApiError(409, { error: { code, message: 'Synthetic stale claim' } }, ''),
      );
      expect(await escalateCase(caseId)).toEqual({
        code,
        error: 'Synthetic stale claim',
        checkClaim: true,
      });
    },
  );

  it.each([
    new Error('Lost connection'),
    new ApiError(503, undefined, 'Unavailable'),
    new ApiError(200, undefined, 'Unexpected success'),
    new ApiError(408, undefined, 'Uncertain timeout'),
    new ApiError(409, undefined, 'Uncertain conflict'),
  ])('does not encourage a duplicate escalation note after an uncertain write', async (error) => {
    vi.mocked(api).mockRejectedValueOnce(error);
    const result = await escalateCase(caseId);
    expect(result.checkClaim).toBe(true);
    expect(result.error).toContain('check its claim and notes');
    expect(result.success).toBeUndefined();
  });
});
