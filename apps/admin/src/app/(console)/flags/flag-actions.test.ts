import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import type { FlagView, FlagRule } from '@/lib/types';
import { setRollout, saveRules, reloadFlag, reloadFlagRules } from './actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const flag: FlagView = {
  key: 'synthetic.disabled',
  type: 'RELEASE',
  enabled: false,
  rolloutPercent: 0,
  killSwitch: false,
  ruleCount: 1,
  fullyRolledOut: false,
};
const prior: FlagRule[] = [
  { dimension: 'PLATFORM', operator: 'IN', values: ['WEB'], result: false },
];
const draft: FlagRule[] = [
  { dimension: 'PLATFORM', operator: 'IN', values: ['ios', 'IOS', 'web'], result: true },
  { dimension: 'COUNTRY', operator: 'NOT_IN', values: ['in', 'GB'], result: false },
];
const canonical: FlagRule[] = [
  { dimension: 'PLATFORM', operator: 'IN', values: ['IOS', 'WEB'], result: true },
  { dimension: 'COUNTRY', operator: 'NOT_IN', values: ['IN', 'GB'], result: false },
];
const note = 'Synthetic disabled flag test only';
const path = '/api/v1/admin/flags',
  rulesPath = `${path}/${flag.key}/rules`;
const read = { method: 'GET', cache: 'no-store', expectedStatus: 200 };
const priorView = { flagKey: flag.key, evaluable: true, rules: prior };
beforeEach(() => vi.resetAllMocks());
function rulePreflight() {
  vi.mocked(api).mockResolvedValueOnce([flag]).mockResolvedValueOnce(priorView);
}
it('exact rollout honors disabled stored percentage, current key and native 200', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce([flag])
    .mockResolvedValueOnce({ ...flag, rolloutPercent: 7 });
  const r = await setRollout(flag, false, 7, note);
  expect(r.flag?.rolloutPercent).toBe(7);
  expect(r.success).toContain('is off');
  expect(api).toHaveBeenNthCalledWith(1, path, read);
  expect(api).toHaveBeenNthCalledWith(2, `${path}/${flag.key}/rollout`, {
    method: 'PUT',
    expectedStatus: 200,
    body: { enabled: false, rolloutPercent: 7 },
    justification: note,
  });
});
it.each(
  [
    [{ ...flag, key: 'other.flag' }],
    [{ ...flag, rolloutPercent: 1 }],
    [{ ...flag, killSwitch: true }],
    [flag, flag],
    [{ ...flag, ruleCount: 2 }],
    null,
  ].map((raw) => [raw]),
)('stale/malformed target prevents rollout request %j', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce(raw);
  const r = await setRollout(flag, false, 7, note);
  expect(r.check).toBe(true);
  expect(api).toHaveBeenCalledTimes(1);
});
it.each([
  { ...flag, key: 'other.flag', rolloutPercent: 7 },
  { ...flag, enabled: true, rolloutPercent: 7 },
  flag,
  { ...flag, rolloutPercent: 7, killSwitch: true },
  { ...flag, rolloutPercent: 7, ruleCount: 2 },
  { ...flag, rolloutPercent: 7, fullyRolledOut: true },
  null,
])('wrong rollout receipt cannot claim success %j', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce([flag]).mockResolvedValueOnce(raw);
  const r = await setRollout(flag, false, 7, note);
  expect(r.check).toBe(true);
  expect(r.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(2);
});
it('native kill-switch permission remains named, no fake success or replay', async () => {
  const kill = { ...flag, type: 'KILL_SWITCH', killSwitch: true, ruleCount: 0 };
  vi.mocked(api)
    .mockResolvedValueOnce([kill])
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Synthetic denial' } }, 'fixture'),
    );
  const r = await setRollout(kill, true, 0, note);
  expect(r.error).toContain('flags:killswitch:write');
  expect(r.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(2);
});
it('ordered rule receipt matches actual backend case-fold/dedup, retains every supplied value and exact order', async () => {
  rulePreflight();
  vi.mocked(api).mockResolvedValueOnce({ flagKey: flag.key, evaluable: true, rules: canonical });
  const r = await saveRules(flag, prior, draft, note);
  expect(r.saved?.rules).toEqual(canonical);
  expect(r.success).toContain('2 targeting rule');
  expect(api).toHaveBeenNthCalledWith(2, rulesPath, read);
  expect(api).toHaveBeenNthCalledWith(3, rulesPath, {
    method: 'PUT',
    expectedStatus: 200,
    body: { rules: draft },
    justification: note,
  });
});
it.each([
  { ...priorView, flagKey: 'other.flag' },
  { ...priorView, evaluable: false },
  { ...priorView, rules: [{ ...prior[0], result: true }] },
  { ...priorView, rules: [] },
  null,
])('stale rule snapshot no targeting write %j', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce([flag]).mockResolvedValueOnce(raw);
  const r = await saveRules(flag, prior, draft, note);
  expect(r.check).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  { flagKey: 'other.flag', evaluable: true, rules: canonical },
  { flagKey: flag.key, evaluable: false, rules: canonical },
  { flagKey: flag.key, evaluable: true, rules: [...canonical].reverse() },
  {
    flagKey: flag.key,
    evaluable: true,
    rules: [{ ...canonical[0], values: ['IOS'] }, canonical[1]],
  },
  { flagKey: flag.key, evaluable: true, rules: [{ ...canonical[0], result: false }, canonical[1]] },
  { flagKey: flag.key, evaluable: true, rules: [] },
  null,
])('wrong ordered targeting receipt remains unconfirmed %j', async (raw) => {
  rulePreflight();
  vi.mocked(api).mockResolvedValueOnce(raw);
  const r = await saveRules(flag, prior, draft, note);
  expect(r.check).toBe(true);
  expect(r.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(3);
});
it('intentional clear preserves exact empty list and native status', async () => {
  rulePreflight();
  vi.mocked(api).mockResolvedValueOnce({ flagKey: flag.key, evaluable: true, rules: [] });
  const r = await saveRules(flag, prior, [], note);
  expect(r.saved?.rules).toEqual([]);
  expect(r.success).toContain('no targeting rules');
  expect(api).toHaveBeenNthCalledWith(3, rulesPath, {
    method: 'PUT',
    expectedStatus: 200,
    body: { rules: [] },
    justification: note,
  });
});
it('supplied invalid blank value or result is not silently discarded or mutated', async () => {
  expect(
    (
      await saveRules(
        flag,
        prior,
        [{ dimension: 'PLATFORM', operator: 'IN', result: true, values: ['ios', ' '] }],
        note,
      )
    ).error,
  ).toBeDefined();
  expect(api).not.toHaveBeenCalled();
});
it('native semantic field error retained without extra writes', async () => {
  rulePreflight();
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(
      400,
      {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Rejected',
          details: [
            {
              field: 'rules[0].values',
              code: 'UNKNOWN_PLATFORM',
              message: 'The platform is ios, android or web.',
            },
          ],
        },
      },
      'fixture',
    ),
  );
  const r = await saveRules(flag, prior, draft, note);
  expect(r.fieldErrors?.['rules[0].values']).toContain('platform');
  expect(r.check).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(3);
});
it('actual reload checks exact current key and rules count without claiming previous change', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce([{ ...flag, rolloutPercent: 5 }])
    .mockResolvedValueOnce(priorView);
  const r = await reloadFlagRules(flag);
  expect(r.saved?.rules).toEqual(prior);
  expect(r.success).toBeUndefined();
  vi.mocked(api)
    .mockResolvedValueOnce([{ ...flag, ruleCount: 2 }])
    .mockResolvedValueOnce(priorView);
  expect((await reloadFlagRules(flag)).check).toBe(true);
  vi.mocked(api).mockResolvedValueOnce([flag]);
  expect((await reloadFlag(flag)).flag).toEqual(flag);
  expect(api).toHaveBeenCalledTimes(5);
});
