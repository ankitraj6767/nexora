import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { ApiError, api } from '@/lib/api';
import { releaseCase } from './actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const caseId = '00000000-0000-4000-8000-000000000001';
const path = `/api/v1/moderation/cases/${caseId}/release`;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(redirect).mockImplementation(() => {
    throw new Error('NEXT_REDIRECT');
  });
});

describe('release claim', () => {
  it('returns to the queue only after the server accepts the release', async () => {
    vi.mocked(api).mockResolvedValueOnce(undefined);
    await expect(releaseCase(caseId)).rejects.toThrow('NEXT_REDIRECT');
    expect(api).toHaveBeenCalledExactlyOnceWith(path, { method: 'POST' });
    expect(revalidatePath).toHaveBeenCalledExactlyOnceWith('/queues');
    expect(redirect).toHaveBeenCalledExactlyOnceWith('/queues');
  });

  it('keeps the case open after a permission refusal, with the reason and reference', async () => {
    vi.mocked(api).mockRejectedValueOnce(
      new ApiError(
        403,
        { error: { code: 'FORBIDDEN', message: 'Denied', requestId: 'synthetic-request' } },
        'Denied',
      ),
    );
    const result = await releaseCase(caseId);
    expect(result.error).toContain('moderation:case:release');
    expect(result.error).toContain('synthetic-request');
    expect(result.checkClaim).toBeUndefined();
    expect(api).toHaveBeenCalledExactlyOnceWith(path, { method: 'POST' });
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });

  it.each([
    new ApiError(403, { error: { code: 'CASE_NOT_ASSIGNED', message: 'Not assigned' } }, ''),
    new ApiError(404, { error: { code: 'CASE_NOT_FOUND', message: 'Not found' } }, ''),
  ])('asks to refresh the case after a lost assignment (%s)', async (error) => {
    vi.mocked(api).mockRejectedValueOnce(error);
    expect(await releaseCase(caseId)).toEqual({ error: error.message, checkClaim: true });
    expect(api).toHaveBeenCalledExactlyOnceWith(path, { method: 'POST' });
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });

  it.each([new TypeError('offline'), new ApiError(503, undefined, 'Unavailable')])(
    'does not retry or imply success after an uncertain release (%s)',
    async (error) => {
      vi.mocked(api).mockRejectedValueOnce(error);
      const result = await releaseCase(caseId);
      expect(result.error).toContain('could not confirm');
      expect(result.checkClaim).toBe(true);
      expect(api).toHaveBeenCalledExactlyOnceWith(path, { method: 'POST' });
      expect(revalidatePath).not.toHaveBeenCalled();
      expect(redirect).not.toHaveBeenCalled();
    },
  );
});
