import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import type { RiskTarget } from './risk-receipt';
import { clearTrustOverride, overrideTrust, recomputeRisk, reloadRisk } from './actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const userId = '00000000-0000-4000-8000-000000000001';
const actor = '00000000-0000-4000-8000-000000000002';
const other = '00000000-0000-4000-8000-000000000003';
const computedAt = '2026-12-25T00:00:00Z',
  newComputedAt = '2026-12-25T01:00:00Z';
const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
const reason = 'Synthetic staff trust override reason';
const before: RiskTarget = {
  userId,
  score: 5,
  computedLevel: 'T1',
  effectiveLevel: 'T1',
  signalCount: 1,
  stale: false,
  computedAt,
};
const pinned: RiskTarget = {
  ...before,
  effectiveLevel: 'T2',
  override: {
    trustLevel: 'T2',
    setBy: actor,
    reason,
    createdAt: '2026-12-25T01:00:00Z',
    expiresAt,
    previousLevel: 'T1',
  },
};
const read = { method: 'GET', cache: 'no-store', expectedStatus: 200 };
const path = `/api/v1/admin/security/accounts/${userId}`;
beforeEach(() => vi.resetAllMocks());
function preflight(raw: unknown = before) {
  vi.mocked(api).mockResolvedValueOnce({ userId: actor }).mockResolvedValueOnce(raw);
}
it('pin requires exact actor/current risk and actual override user/level/expiry/reason receipt', async () => {
  preflight({ ...before, factors: ['Synthetic internal factors'] });
  vi.mocked(api).mockResolvedValueOnce({
    ...pinned,
    factors: ['Synthetic internal factors'],
    override: { ...pinned.override, unexpected: 'Never return this' },
  });
  const result = await overrideTrust(before, 'T2', expiresAt, ` ${reason} `);
  expect(result.risk).toMatchObject(pinned);
  expect(result.success).toContain('Pinned at T2');
  expect(JSON.stringify(result)).not.toContain('Synthetic internal factors');
  expect(JSON.stringify(result)).not.toContain('Never return this');
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', read],
    [`${path}/risk`, read],
    [
      `${path}/trust-level`,
      { method: 'PUT', expectedStatus: 200, body: { trustLevel: 'T2', expiresAt, reason } },
    ],
  ]);
});
it('clear requires current exact override and actual computed level, exact audited header', async () => {
  preflight(pinned);
  vi.mocked(api).mockResolvedValueOnce(before);
  const result = await clearTrustOverride(pinned, ` ${reason} `);
  expect(result.risk).toEqual({ ...before, override: undefined });
  expect(result.success).toContain('computed level (T1)');
  expect(api).toHaveBeenNthCalledWith(3, `${path}/trust-level`, {
    method: 'DELETE',
    expectedStatus: 200,
    justification: reason,
  });
});
it('recompute confirms exact account and new assessment, truthfully reports stale flag if newer signals arrived', async () => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce({
    ...before,
    score: 6,
    computedAt: newComputedAt,
    stale: true,
  });
  const result = await recomputeRisk(before);
  expect(result.success).toContain('Newer evidence');
  expect(result.risk?.computedAt).toBe(newComputedAt);
  expect(api).toHaveBeenNthCalledWith(3, `${path}/risk/recompute`, {
    method: 'POST',
    expectedStatus: 200,
  });
});
it.each([
  { ...before, userId: other },
  { ...before, computedAt: newComputedAt },
  { ...before, score: 6 },
  { ...before, stale: true },
  pinned,
  null,
])('stale or malformed current account risk never writes %j', async (raw) => {
  preflight(raw);
  const result = await overrideTrust(before, 'T2', expiresAt, reason);
  expect(result.check).toBe(true);
  expect(result.error).toContain('No change was attempted');
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  { ...pinned, userId: other },
  { ...pinned, effectiveLevel: 'T1' },
  { ...pinned, override: { ...pinned.override, setBy: other } },
  { ...pinned, override: { ...pinned.override, trustLevel: 'T3' } },
  { ...pinned, override: { ...pinned.override, reason: 'Different' } },
  { ...pinned, override: { ...pinned.override, expiresAt: '2030-01-01T00:00:00Z' } },
  { ...pinned, override: { ...pinned.override, previousLevel: 'TR' } },
  { ...pinned, override: null },
  null,
])('incorrect pin receipt never claims success %j', async (raw) => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce(raw);
  const result = await overrideTrust(before, 'T2', expiresAt, reason);
  expect(result.check).toBe(true);
  expect(result.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(3);
});
it('existing same override receipt is not proof of a new pin', async () => {
  preflight(pinned);
  vi.mocked(api).mockResolvedValueOnce({
    ...pinned,
    override: { ...pinned.override, previousLevel: 'T2' },
  });
  expect((await overrideTrust(pinned, 'T2', expiresAt, reason)).check).toBe(true);
});
it.each([pinned, { ...before, userId: other }, { ...before, effectiveLevel: 'TR' }, null])(
  'clear cannot claim removal on wrong account or still pinned %j',
  async (raw) => {
    preflight(pinned);
    vi.mocked(api).mockResolvedValueOnce(raw);
    expect((await clearTrustOverride(pinned, reason)).check).toBe(true);
    expect(api).toHaveBeenCalledTimes(3);
  },
);
it.each([before, { ...before, userId: other, computedAt: newComputedAt }, null])(
  'old/wrong recompute receipt not a confirmed fresh assessment %j',
  async (raw) => {
    preflight();
    vi.mocked(api).mockResolvedValueOnce(raw);
    expect((await recomputeRisk(before)).check).toBe(true);
    expect(api).toHaveBeenCalledTimes(3);
  },
);
it('fresh read neither claims success nor repeats an earlier action', async () => {
  vi.mocked(api).mockResolvedValueOnce(pinned);
  const result = await reloadRisk(before);
  expect(result.risk).toMatchObject(pinned);
  expect(result.success).toBeUndefined();
  expect(vi.mocked(api).mock.calls).toEqual([[`${path}/risk`, read]]);
});
it('invalid expiry/missing override and actor prevent writes, existing self-target enforcement is server-side', async () => {
  expect((await overrideTrust(before, 'T2', 'invalid', reason)).error).toBeTruthy();
  expect((await clearTrustOverride(before, reason)).error).toBeTruthy();
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce({ userId: 'wrong' });
  expect((await recomputeRisk(before)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(1);
});
it('permission and MFA refusal remain explicit', async () => {
  preflight();
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'fixture'),
  );
  expect((await overrideTrust(before, 'T2', expiresAt, reason)).error).toContain(
    'security:trust-level:override',
  );
  preflight(pinned);
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(403, { error: { code: 'MFA_REQUIRED', message: 'Stronger factor' } }, 'fixture'),
  );
  expect((await clearTrustOverride(pinned, reason)).needsPasskey).toBe(true);
});
it.each([404, 408, 409, 503])(
  'uncertain result %i never retries/claims success',
  async (status) => {
    preflight();
    vi.mocked(api).mockRejectedValueOnce(
      new ApiError(status, { error: { code: 'TEST', message: 'Synthetic failure' } }, 'fixture'),
    );
    expect((await overrideTrust(before, 'T2', expiresAt, reason)).check).toBe(true);
    expect(api).toHaveBeenCalledTimes(3);
  },
);
it('transport loss on clear never repeats a write', async () => {
  preflight(pinned);
  vi.mocked(api).mockRejectedValueOnce(Error('transport'));
  expect((await clearTrustOverride(pinned, reason)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(3);
});
