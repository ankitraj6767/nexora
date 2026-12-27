import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  checkedFlags,
  checkedStaleFlags,
  checkedFlagRules,
  readFlags,
  readStaleFlags,
  readRulesByFlag,
} from './flags-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const flag = {
  key: 'synthetic.release',
  type: 'RELEASE',
  enabled: false,
  rolloutPercent: 0,
  killSwitch: false,
  ruleCount: 0,
  fullyRolledOut: false,
};
const kill = { ...flag, key: 'synthetic.switch', type: 'KILL_SWITCH', killSwitch: true };
const stale = { key: flag.key, fullyRolledOutAt: '2026-10-01T00:00:00Z' };
const rules = { flagKey: flag.key, evaluable: true, rules: [] };
beforeEach(() => vi.resetAllMocks());
it('projects exact current catalogue and checks duplicate keys, bool and count', () => {
  expect(checkedFlags([{ ...flag, privateFixture: 'omitted' }, kill])).toEqual([flag, kill]);
  expect(checkedFlags([flag, flag])).toBeNull();
  expect(checkedFlags([{ ...flag, ruleCount: -1 }])).toBeNull();
  expect(checkedFlags([{ ...flag, fullyRolledOut: true }])).toBeNull();
});
it('keeps authorization-marked release separate from operational type', () => {
  const release = { ...flag, killSwitch: true };
  expect(checkedFlags([release])).toEqual([release]);
  expect(checkedFlagRules(rules, release)).toEqual(rules);
  expect(checkedFlagRules({ ...rules, flagKey: kill.key, evaluable: false }, kill)).toBeNull();
});
it('stale native metadata independently verified and whitelisted', () => {
  expect(checkedStaleFlags([{ ...stale, description: null, privateFixture: 'omitted' }])).toEqual([
    stale,
  ]);
  expect(checkedStaleFlags([stale, stale])).toBeNull();
  expect(checkedStaleFlags([{ ...stale, fullyRolledOutAt: '2026-02-30T00:00:00Z' }])).toBeNull();
  expect(
    checkedStaleFlags([
      { ...stale, fullyRolledOutAt: '2026-11-01T00:00:00Z' },
      { ...stale, key: 'synthetic.other' },
    ]),
  ).toBeNull();
});
it('exact independent rules key/evaluability/count; no fake empty if changed', () => {
  expect(checkedFlagRules(rules, flag)).toEqual(rules);
  expect(checkedFlagRules({ ...rules, flagKey: 'synthetic.other' }, flag)).toBeNull();
  expect(checkedFlagRules({ ...rules, evaluable: false }, flag)).toBeNull();
  expect(checkedFlagRules(rules, { ...flag, ruleCount: 1 })).toBeNull();
  expect(
    checkedFlagRules(
      {
        ...rules,
        rules: [{ dimension: 'COUNTRY', operator: 'GTE', values: ['US'], result: true }],
      },
      { ...flag, ruleCount: 1 },
    ),
  ).toBeNull();
});
it('reads exact native list/stale independently and preserves unavailable/denied', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce([flag])
    .mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'))
    .mockResolvedValueOnce([flag, flag]);
  expect((await readFlags()).status).toBe('ok');
  expect((await readStaleFlags()).status).toBe('forbidden');
  expect((await readFlags()).status).toBe('error');
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/admin/flags', {
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/admin/flags/stale', {
    expectedStatus: 200,
    cache: 'no-store',
  });
});
it('confirms zero rules before editor without reading ignored operational type', async () => {
  vi.mocked(api).mockResolvedValueOnce(rules);
  const results = await readRulesByFlag([flag, kill]);
  expect(results.get(flag.key)).toEqual({ status: 'ok', data: rules });
  expect(results.has(kill.key)).toBe(false);
  expect(api).toHaveBeenCalledOnce();
  expect(api).toHaveBeenCalledWith('/api/v1/admin/flags/synthetic.release/rules', {
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect((await readRulesByFlag([flag, flag])).size).toBe(0);
  expect(api).toHaveBeenCalledOnce();
});
