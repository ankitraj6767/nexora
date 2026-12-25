import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import type { RuntimeSetting } from '@/lib/types';
import { reloadSetting, writeSetting } from './actions';
import { equivalent } from './config-receipt';

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const actor = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const updatedAt = '2026-12-25T00:00:00Z';
const key = 'limits.synthetic-test';
const before: RuntimeSetting = {
  key,
  type: 'INTEGER',
  description: 'Synthetic setting only',
  min: '1',
  max: '100',
  defaultValue: '5',
  effectiveValue: '5',
  rateLimit: false,
  version: 0,
};
const changed = {
  ...before,
  override: '10',
  effectiveValue: '10',
  version: 1,
  updatedAt,
  updatedBy: actor,
};
const reverted = { ...changed, override: null, effectiveValue: '5', version: 2 };
const note = 'Synthetic audit justification for setting';
const read = { method: 'GET', cache: 'no-store', expectedStatus: 200 };
const path = `/api/v1/admin/config/${key}`;
beforeEach(() => vi.resetAllMocks());
function preflight(raw: unknown = before) {
  vi.mocked(api).mockResolvedValueOnce({ userId: actor }).mockResolvedValueOnce(raw);
}

it('uses exact actor/current key and CAS, accepts canonical whole number, no Flight revalidation', async () => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce(changed);
  const result = await writeSetting(before, ' +010 ', ` ${note} `);
  expect(result.setting).toEqual(changed);
  expect(result.success).toContain('is now 10');
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', read],
    [path, read],
    [
      '/api/v1/admin/config',
      {
        method: 'PUT',
        expectedStatus: 200,
        body: { key, value: '+010', expectedVersion: 0 },
        justification: note,
      },
    ],
  ]);
});
it('exact revert checks default override null, version and actor', async () => {
  preflight(changed);
  vi.mocked(api).mockResolvedValueOnce(reverted);
  expect((await writeSetting(changed, null, note)).setting).toEqual(reverted);
  expect(api).toHaveBeenNthCalledWith(3, '/api/v1/admin/config', {
    method: 'PUT',
    expectedStatus: 200,
    body: { key, value: null, expectedVersion: 1 },
    justification: note,
  });
});
it('canonical no-op explicitly says no new change, never invents a version', async () => {
  preflight(changed);
  vi.mocked(api).mockResolvedValueOnce(changed);
  const result = await writeSetting(changed, '010', note);
  expect(result.success).toContain('No configuration change was recorded');
  expect(result.setting?.version).toBe(1);
});
it.each([
  { ...before, key: 'limits.other' },
  { ...before, version: 1 },
  { ...before, effectiveValue: '6' },
  { ...before, type: 'DURATION' },
  { ...before, rateLimit: true },
  null,
])('stale or malformed preflight does not write %j', async (raw) => {
  preflight(raw);
  const result = await writeSetting(before, '10', note);
  expect(result.check).toBe(true);
  expect(result.error).toContain('No change was attempted');
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  { ...changed, key: 'limits.other' },
  { ...changed, version: 0 },
  { ...changed, version: 2 },
  { ...changed, override: '11', effectiveValue: '11' },
  { ...changed, effectiveValue: '11' },
  { ...changed, updatedBy: other },
  { ...changed, updatedAt: null },
  { ...changed, rateLimit: true },
  { ...changed, override: null },
  null,
])('never claims mismatched write receipt %j', async (raw) => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce(raw);
  const result = await writeSetting(before, '10', note);
  expect(result.check).toBe(true);
  expect(result.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(3);
});
it.each([
  { ...reverted, override: '5' },
  { ...reverted, effectiveValue: '10' },
  { ...reverted, version: 1 },
])('does not claim an incorrect revert %j', async (raw) => {
  preflight(changed);
  vi.mocked(api).mockResolvedValueOnce(raw);
  expect((await writeSetting(changed, null, note)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(3);
});
it('exact reload is a read only, rejects lower version and wrong definition', async () => {
  vi.mocked(api).mockResolvedValueOnce(reverted);
  const result = await reloadSetting(changed);
  expect(result.setting).toEqual(reverted);
  expect(result.success).toBeUndefined();
  expect(vi.mocked(api).mock.calls).toEqual([[path, read]]);
  vi.mocked(api).mockResolvedValueOnce(before);
  expect((await reloadSetting(changed)).check).toBe(true);
  vi.mocked(api).mockResolvedValueOnce({ ...reverted, key: 'limits.other' });
  expect((await reloadSetting(changed)).check).toBe(true);
});
it('fresh step-up challenge preserved, later explicit attempt rechecks state', async () => {
  preflight();
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(403, { error: { code: 'STEP_UP_REQUIRED', message: 'Fresh factor' } }, 'fixture'),
  );
  expect((await writeSetting(before, '10', note)).needsStepUp).toBe(true);
  preflight(changed);
  expect((await writeSetting(before, '10', note)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(5);
});
it('bounds refusal and moderator permission preserved', async () => {
  preflight();
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'fixture'),
  );
  expect((await writeSetting(before, '10', note)).error).toContain('config:write');
  preflight();
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(
      400,
      {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Outside bounds',
          details: [{ field: 'value', code: 'OUT_OF_BOUNDS', message: 'Out of bounds' }],
        },
      },
      'fixture',
    ),
  );
  expect((await writeSetting(before, '999999999', note)).code).toBe('VALIDATION_FAILED');
  expect(api).toHaveBeenCalledTimes(6);
});
it('rate limit refusal names both permissions and no automatic retry', async () => {
  const rate = { ...before, key: 'ratelimit.synthetic-test', rateLimit: true };
  preflight(rate);
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'fixture'),
  );
  expect((await writeSetting(rate, '10', note)).error).toContain('config:ratelimit:write');
  expect(api).toHaveBeenCalledTimes(3);
});
it.each([404, 408, 409, 503])(
  'uncertain status %i blocks for fresh read, no repeat write',
  async (status) => {
    preflight();
    vi.mocked(api).mockRejectedValueOnce(
      new ApiError(status, { error: { code: 'TEST', message: 'Synthetic failure' } }, 'fixture'),
    );
    expect((await writeSetting(before, '10', note)).check).toBe(true);
    expect(api).toHaveBeenCalledTimes(3);
  },
);
it('transport error and malformed actor never claim a success', async () => {
  preflight();
  vi.mocked(api).mockRejectedValueOnce(Error('transport'));
  expect((await writeSetting(before, '10', note)).check).toBe(true);
  vi.mocked(api).mockResolvedValueOnce({ userId: 'wrong' });
  expect((await writeSetting(before, '10', note)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(4);
});
it.each([
  ['P1D', 'PT24H'],
  ['PT60M', 'PT1H'],
  ['PT1.000000001S', 'PT1.000000001S'],
  ['PT-0.5S', 'PT-0.5S'],
  ['-PT-1H', 'PT1H'],
  ['PT1,5S', 'PT1.5S'],
  ['pt1h', 'PT1H'],
  ['PT-1H30M', 'PT-30M'],
  ['PT0.000000001S', 'PT0.000000001S'],
])('compares canonical durations without number rounding %s', (a, b) =>
  expect(equivalent('DURATION', a, b)).toBe(true),
);
it.each([
  ['PT1S', 'PT1.000000001S'],
  ['P', 'PT0S'],
  ['PT', 'PT0S'],
  ['P1DT', 'PT24H'],
  ['PT1.1234567890S', 'PT1S'],
])('does not equate malformed or different durations %s', (a, b) =>
  expect(equivalent('DURATION', a, b)).toBe(false),
);
it('matches duration write through canonical receipt while leaving server authority', async () => {
  const duration = {
    ...before,
    type: 'DURATION' as const,
    min: 'PT1H',
    max: 'PT48H',
    defaultValue: 'PT2H',
    effectiveValue: 'PT2H',
  };
  const receipt = {
    ...duration,
    override: 'PT24H',
    effectiveValue: 'PT24H',
    version: 1,
    updatedAt,
    updatedBy: actor,
  };
  preflight(duration);
  vi.mocked(api).mockResolvedValueOnce(receipt);
  expect((await writeSetting(duration, 'P1D', note)).setting).toEqual(receipt);
});
