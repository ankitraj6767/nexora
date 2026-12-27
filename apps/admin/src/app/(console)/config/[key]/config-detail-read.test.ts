import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  checkedHistory,
  checkedSelectedSetting,
  readSelectedSetting,
  readSettingHistory,
  selectedCursor,
} from './config-detail-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const key = 'synthetic.count';
const setting = {
  key,
  type: 'INTEGER',
  description: 'Synthetic setting',
  min: '1',
  max: '100',
  defaultValue: '5',
  effectiveValue: '5',
  rateLimit: false,
  version: 0,
};
const row = {
  id: '00000000-0000-4000-8000-000000000003',
  key,
  version: 2,
  reason: 'Synthetic reason',
  changedBy: '00000000-0000-4000-8000-000000000001',
  changedAt: '2026-12-27T00:00:00.123456Z',
  oldValue: '6',
};
const page = { items: [row], nextCursor: null, totalCount: null };
beforeEach(() => vi.resetAllMocks());
it('checks current exact key and never mounts wrong setting', () => {
  expect(checkedSelectedSetting({ ...setting, privateFixture: 'omitted' }, key)).toEqual(setting);
  expect(checkedSelectedSetting({ ...setting, key: 'synthetic.other' }, key)).toBeNull();
});
it('normalizes native nullable old/new and preserves only selected history metadata', () => {
  expect(
    checkedHistory(
      { ...page, items: [{ ...row, newValue: null, privateFixture: 'omitted' }] },
      key,
    ),
  ).toEqual({ items: [row], nextCursor: null });
});
it('retains exact native ms/UUID ordering and distinct rows', () => {
  const second = {
    ...row,
    id: '00000000-0000-4000-8000-000000000002',
    changedAt: '2026-12-27T00:00:00.123999Z',
  };
  expect(checkedHistory({ ...page, items: [row, second] }, key)?.items).toEqual([row, second]);
  expect(checkedHistory({ ...page, items: [second, row] }, key)).toBeNull();
});
it.each([
  { totalCount: 1 },
  { nextCursor: 'cursor_1' },
  { nextCursor: 'bad cursor' },
  { items: [{ ...row, key: 'synthetic.other' }] },
  { items: [{ ...row, changedBy: 'invalid' }] },
  { items: [{ ...row, changedAt: '2026-02-30T00:00:00Z' }] },
  { items: [{ ...row, version: 0 }] },
  { items: [{ ...row, reason: '' }] },
  { items: [row, row] },
  { items: Array(51).fill(row) },
])('rejects malformed or inconsistent history %j', (delta) =>
  expect(checkedHistory({ ...page, ...delta }, key, 'cursor_1')).toBeNull(),
);
it('valid empty continuation stays continuable', () => {
  expect(
    checkedHistory({ items: [], nextCursor: 'next_2', totalCount: null }, key, 'cursor_1'),
  ).toEqual({ items: [], nextCursor: 'next_2' });
});
it('rejects empty or duplicated supplied cursor, accepts missing first page', () => {
  expect(selectedCursor(undefined)).toBeUndefined();
  expect(selectedCursor('')).toBeNull();
  expect(selectedCursor(['cursor_1', 'cursor_2'])).toBeNull();
  expect(selectedCursor('cursor_1')).toBe('cursor_1');
});
it('reads exact current key and history separately; invalid filters never issue requests', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(setting)
    .mockResolvedValueOnce(page)
    .mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'));
  expect((await readSelectedSetting(key)).status).toBe('ok');
  expect((await readSettingHistory(key, 'cursor_1')).status).toBe('ok');
  expect((await readSettingHistory(key)).status).toBe('forbidden');
  expect((await readSettingHistory(key, null)).status).toBe('error');
  expect((await readSelectedSetting('invalid key')).status).toBe('error');
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/admin/config/synthetic.count', {
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect(api).toHaveBeenNthCalledWith(
    2,
    '/api/v1/admin/config/synthetic.count/history?limit=50&cursor=cursor_1',
    { expectedStatus: 200, cache: 'no-store' },
  );
  expect(api).toHaveBeenCalledTimes(3);
});
