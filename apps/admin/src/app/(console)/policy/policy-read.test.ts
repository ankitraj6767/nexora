import { expect, it, vi, beforeEach } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedPolicy, policyVersion, readPolicy, POLICY_REASONS } from './policy-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const reasons = POLICY_REASONS.map((reason) => ({
  reason,
  severity: 3,
  slaMinutes: 30,
  queue: 'SYNTHETIC_QUEUE',
}));
const start = '2026-12-26T12:00:00.000000001Z';
const page = { version: 2, effectiveFrom: start, reasons, triageWeights: { syntheticSignal: -1 } };
beforeEach(() => vi.resetAllMocks());
it.each([undefined, ''])('explicit current selection %s', (raw) =>
  expect(policyVersion(raw)).toBeUndefined(),
);
it.each(['0', '01', '1e3', '1.2', '-1', '2147483648', ' 2', ['2', '3']])(
  'rejects malformed historical selection %j',
  (raw) => expect(policyVersion(raw)).toBeNull(),
);
it('accepts a precise positive native integer version', () => {
  expect(policyVersion('2147483647')).toBe(2147483647);
  expect(checkedPolicy(page, 2)?.version).toBe(2);
  expect(checkedPolicy(page, 1)).toBeNull();
});
it('projects verified taxonomy with nullable metadata only', () => {
  const result = checkedPolicy(
    {
      ...page,
      privateFixture: 'omitted',
      reasons: reasons.map((r) => ({ ...r, privateFixture: 'omitted' })),
    },
    2,
  );
  expect(result).toEqual({
    ...page,
    effectiveTo: null,
    reasons: reasons.map((r) => ({ ...r, autoAction: null, escalation: null })),
  });
});
it.each([
  { version: 0 },
  { effectiveFrom: '2026-02-30T00:00:00Z' },
  { effectiveTo: '2026-12-26T12:00:00Z' },
  { reasons: [] },
  { reasons: reasons.slice(1) },
  { reasons: [...reasons.slice(1), reasons[1]] },
  { reasons: [{ ...reasons[0], reason: 'UNKNOWN' }, ...reasons.slice(1)] },
  { reasons: [{ ...reasons[0], severity: 0 }, ...reasons.slice(1)] },
  { reasons: [{ ...reasons[0], slaMinutes: 0 }, ...reasons.slice(1)] },
  { reasons: [...reasons].reverse() },
  { triageWeights: { syntheticSignal: '1' } },
  { triageWeights: { syntheticSignal: 2147483648 } },
])('rejects malformed/incomplete native policy metadata %j', (delta) =>
  expect(checkedPolicy({ ...page, ...delta }, 2)).toBeNull(),
);
it('retains explicit server selection and permission/not found/unconfirmed outcomes', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce(page);
  expect((await readPolicy()).status).toBe('ok');
  expect((await readPolicy(2)).status).toBe('ok');
  expect((await readPolicy(1)).status).toBe('error');
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/moderation/policy', {
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/moderation/policy?version=2', {
    expectedStatus: 200,
    cache: 'no-store',
  });
  vi.mocked(api)
    .mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'))
    .mockRejectedValueOnce(new ApiError(404, undefined, 'Missing'));
  expect((await readPolicy(2)).status).toBe('forbidden');
  expect((await readPolicy(2)).status).toBe('not-found');
  expect((await readPolicy(0)).status).toBe('error');
  expect(api).toHaveBeenCalledTimes(5);
});
