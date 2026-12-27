import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedSettings, readSettings } from './config-list-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const setting = {
  key: 'synthetic.count',
  type: 'INTEGER',
  description: 'Synthetic count',
  min: '1',
  max: '100',
  defaultValue: '5',
  effectiveValue: '5',
  rateLimit: false,
  version: 0,
};
const updated = {
  ...setting,
  version: 1,
  updatedAt: '2026-12-27T00:00:00Z',
  updatedBy: '00000000-0000-4000-8000-000000000001',
};
beforeEach(() => vi.resetAllMocks());
it('normalizes native nullable fields and projects only setting metadata', () => {
  expect(
    checkedSettings([
      { ...setting, override: null, updatedAt: null, updatedBy: null, privateFixture: 'omitted' },
    ]),
  ).toEqual([setting]);
  expect(checkedSettings([{ ...updated, override: null }])).toEqual([updated]);
});
it('keeps stored older override distinct from effective current value', () => {
  const historical = { ...updated, override: '200' };
  expect(checkedSettings([historical])).toEqual([historical]);
  expect(checkedSettings([{ ...updated, override: '6', effectiveValue: '6' }])).not.toBeNull();
});
it.each(
  [
    [setting, setting],
    [{ ...setting, key: 'invalid key' }],
    [{ ...setting, override: '6' }],
    [{ ...setting, effectiveValue: '6' }],
    [{ ...setting, min: 'invalid' }],
    [{ ...setting, version: 1 }],
    [{ ...updated, version: 2147483648 }],
    Array(1001).fill(setting),
  ].map((raw) => ({ raw })),
)('rejects malformed catalogue with no partial controls', ({ raw }) =>
  expect(checkedSettings(raw)).toBeNull(),
);
it('genuine empty is distinct from denied and unconfirmed native response', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([setting, setting])
    .mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'));
  expect(await readSettings()).toEqual({ status: 'ok', data: [] });
  expect((await readSettings()).status).toBe('error');
  expect((await readSettings()).status).toBe('forbidden');
  expect(api).toHaveBeenCalledWith('/api/v1/admin/config', {
    expectedStatus: 200,
    cache: 'no-store',
  });
});
