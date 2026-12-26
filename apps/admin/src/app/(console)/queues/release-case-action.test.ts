import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '@/lib/api';
import { releaseCase } from './actions';

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const caseId = '00000000-0000-4000-8000-000000000001';
const path = `/api/v1/moderation/cases/${caseId}/release`;

beforeEach(() => {
  vi.resetAllMocks();
});

describe('release claim', () => {
  it('returns to the queue only after the server accepts the release', async () => {
    vi.mocked(api).mockResolvedValueOnce(undefined);
    await expect(releaseCase(caseId)).resolves.toEqual({ released: true });
    expect(api).toHaveBeenCalledExactlyOnceWith(path, { method: 'POST', expectedStatus: 204 });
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
    expect(api).toHaveBeenCalledExactlyOnceWith(path, { method: 'POST', expectedStatus: 204 });
  });

  it.each([
    new ApiError(403, { error: { code: 'CASE_NOT_ASSIGNED', message: 'Not assigned' } }, ''),
    new ApiError(404, { error: { code: 'CASE_NOT_FOUND', message: 'Not found' } }, ''),
  ])('asks to refresh the case after a lost assignment (%s)', async (error) => {
    vi.mocked(api).mockRejectedValueOnce(error);
    expect(await releaseCase(caseId)).toEqual({ error: error.message, checkClaim: true });
    expect(api).toHaveBeenCalledExactlyOnceWith(path, { method: 'POST', expectedStatus: 204 });
  });

  it.each([
    new TypeError('offline'),
    new ApiError(503, undefined, 'Unavailable'),
    new ApiError(200, undefined, 'Unexpected'),
    new ApiError(408, undefined, 'Timeout'),
    new ApiError(409, undefined, 'Conflict'),
  ])('does not retry or imply success after an uncertain release (%s)', async (error) => {
    vi.mocked(api).mockRejectedValueOnce(error);
    const result = await releaseCase(caseId);
    expect(result.error).toContain('could not confirm');
    expect(result.checkClaim).toBe(true);
    expect(api).toHaveBeenCalledExactlyOnceWith(path, { method: 'POST', expectedStatus: 204 });
  });
  it('rejects an invalid case before any request', async () => {
    expect(await releaseCase('../wrong')).toEqual({ error: 'Invalid case.' });
    expect(api).not.toHaveBeenCalled();
  });
  it('does not navigate on a contradictory nonempty no-content receipt', async () => {
    vi.mocked(api).mockResolvedValueOnce({ value: 1 });
    expect(await releaseCase(caseId)).toMatchObject({ checkClaim: true });
    expect(api).toHaveBeenCalledTimes(1);
  });
});
