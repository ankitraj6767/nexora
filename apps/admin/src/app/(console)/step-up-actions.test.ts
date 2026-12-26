import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { stepUpWithCode } from './step-up-actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
beforeEach(() => vi.resetAllMocks());
it('only exact native 200 factor receipt returns confirmed', async () => {
  vi.mocked(api).mockResolvedValueOnce({
    steppedUpAt: '2026-12-25T12:00:00Z',
    validForSeconds: 900,
  });
  expect((await stepUpWithCode('000 000')).success).toBe('Confirmed.');
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/auth/step-up', {
    method: 'POST',
    expectedStatus: 200,
    body: { code: '000000' },
  });
});
it.each([
  null,
  {},
  { steppedUpAt: 'invalid', validForSeconds: 900 },
  { steppedUpAt: '2026-12-25T12:00:00Z', validForSeconds: 0 },
  { steppedUpAt: '2026-12-25T12:00:00Z', validForSeconds: '900' },
  { steppedUpAt: '2026-12-25T12:00:00Z', validForSeconds: 1.5 },
])('malformed factor response never confirms %j', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce(raw);
  const r = await stepUpWithCode('000000');
  expect(r.actionUnconfirmed).toBe(true);
  expect(r.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(1);
});
it.each([
  new Error('transport'),
  new ApiError(503, { error: { code: 'FORBIDDEN', message: 'Synthetic response' } }, 'fixture'),
])('factor transport uncertainty never confirms %j', async (error) => {
  vi.mocked(api).mockRejectedValueOnce(error);
  const r = await stepUpWithCode('000000');
  expect(r.actionUnconfirmed).toBe(true);
  expect(r.success).toBeUndefined();
});
it('native rejected factor remains explicit error rather than a confirmed factor', async () => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(400, { error: { code: 'INVALID_CODE', message: 'Code refused' } }, 'fixture'),
  );
  const r = await stepUpWithCode('000000');
  expect(r.error).toBeDefined();
  expect(r.success).toBeUndefined();
  expect(r.actionUnconfirmed).toBeUndefined();
});
