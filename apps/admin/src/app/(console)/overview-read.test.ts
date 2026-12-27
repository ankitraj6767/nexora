import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedIncidents, checkedOverview, readOverviewSection } from './overview-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const states = {
  PENDING_VERIFICATION: 1,
  ACTIVE: 6,
  DEACTIVATED: 0,
  SUSPENDED: 1,
  BANNED: 1,
  DELETION_PENDING: 1,
  DELETED: 0,
};
const sources = {
  totalAccounts: 'LIVE',
  accountsByState: 'LIVE',
  registeredLast24h: 'LIVE',
  registeredLast7d: 'LIVE',
  activeLast24h: 'LIVE',
  activeLast7d: 'LIVE',
  activeLast30d: 'LIVE',
  staffAccounts: 'LIVE',
};
const account = {
  computedAt: '2026-12-30T12:00:00.123456789Z',
  totalAccounts: 10,
  accountsByState: states,
  registeredLast24h: 1,
  registeredLast7d: 2,
  activeLast24h: 2,
  activeLast7d: 3,
  activeLast30d: 6,
  staffAccounts: 1,
  metricSources: sources,
  caveats: ['Native source', 'Native active semantics', 'Native volume scope'],
};
const incidents = { open: 2, mitigated: 1, bySeverity: { SEV1: 1, SEV2: 0, SEV3: 2, SEV4: 0 } };
beforeEach(() => vi.clearAllMocks());
it('preserves exact current live/rollup and all seven states including genuine zero counts', () => {
  expect(checkedOverview(account)).toEqual(account);
  const rollup = {
    ...account,
    metricSources: Object.fromEntries(Object.keys(sources).map((key) => [key, 'ROLLUP'])),
  };
  expect(checkedOverview(rollup)).toEqual(rollup);
  const zero = {
    ...account,
    totalAccounts: 0,
    registeredLast24h: 0,
    registeredLast7d: 0,
    activeLast24h: 0,
    activeLast7d: 0,
    activeLast30d: 0,
    staffAccounts: 0,
    accountsByState: Object.fromEntries(Object.keys(states).map((key) => [key, 0])),
  };
  expect(checkedOverview(zero)).toEqual(zero);
});
it.each([
  [{ ...account, computedAt: '2026-02-31T12:00:00Z' }, 'invalid instant'],
  [{ ...account, computedAt: '2026-12-30' }, 'missing native time'],
  [{ ...account, totalAccounts: 11 }, 'state sum differs'],
  [
    { ...account, accountsByState: { ...states, ACTIVE: undefined } },
    'missing state cannot infer zero',
  ],
  [{ ...account, accountsByState: { ...states, UNKNOWN: 0 } }, 'unknown extra state'],
  [{ ...account, accountsByState: { ...states, ACTIVE: -1 } }, 'negative state'],
  [
    {
      ...account,
      accountsByState: { ...states, ACTIVE: Number.MAX_SAFE_INTEGER },
      totalAccounts: Number.MAX_SAFE_INTEGER,
    },
    'sum overflow',
  ],
  [{ ...account, activeLast30d: 2 }, 'nonmonotone active windows'],
  [{ ...account, registeredLast24h: 3 }, 'nonmonotone registrations'],
  [{ ...account, staffAccounts: 11 }, 'count exceeds all accounts'],
  [{ ...account, registeredLast7d: 11 }, 'registration exceeds all accounts'],
  [{ ...account, metricSources: undefined }, 'missing current source receipt'],
  [
    { ...account, metricSources: { ...sources, staffAccounts: 'ROLLUP' } },
    'mixed inconsistent current authority source',
  ],
  [{ ...account, metricSources: { ...sources, totalAccounts: 'OTHER' } }, 'unknown source'],
  [{ ...account, caveats: [] }, 'missing native qualification'],
] as const)('rejects malformed overview %s %s', (raw, label) =>
  expect(checkedOverview(raw), label).toBeNull(),
);
it('keeps exact native unresolved open/mitigated counts and all severity zeros', () => {
  expect(checkedIncidents(incidents)).toEqual(incidents);
  expect(
    checkedIncidents({ open: 0, mitigated: 0, bySeverity: { SEV1: 0, SEV2: 0, SEV3: 0, SEV4: 0 } }),
  ).toMatchObject({ open: 0, mitigated: 0 });
});
it.each([
  { ...incidents, open: 1 },
  { ...incidents, mitigated: -1 },
  { ...incidents, bySeverity: { ...incidents.bySeverity, SEV4: undefined } },
  { ...incidents, bySeverity: { ...incidents.bySeverity, SEV5: 0 } },
  { ...incidents, open: Number.MAX_SAFE_INTEGER, mitigated: 1 },
])('rejects inconsistent or overflow incident summary %s', (raw) =>
  expect(checkedIncidents(raw)).toBeNull(),
);
it('requires exact native 200 for distinct independently permissioned reads', async () => {
  vi.mocked(api).mockResolvedValueOnce(account).mockResolvedValueOnce({ malformed: true });
  expect(await readOverviewSection('/api/v1/admin/dashboard', checkedOverview)).toEqual({
    status: 'ok',
    data: account,
  });
  expect(
    await readOverviewSection('/api/v1/admin/incidents/summary', checkedIncidents),
  ).toMatchObject({ status: 'error' });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/admin/dashboard', {
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/admin/incidents/summary', {
    expectedStatus: 200,
    cache: 'no-store',
  });
});
it('keeps native403/404/outage as denied/unavailable, not default zero counts', async () => {
  vi.mocked(api)
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'Denied'),
    )
    .mockRejectedValueOnce(
      new ApiError(404, { error: { code: 'NOT_FOUND', message: 'Missing endpoint' } }, 'Missing'),
    )
    .mockRejectedValueOnce(new Error('Synthetic outage'));
  expect(await readOverviewSection('/api/v1/admin/dashboard', checkedOverview)).toEqual({
    status: 'forbidden',
  });
  expect(
    await readOverviewSection('/api/v1/admin/incidents/summary', checkedIncidents),
  ).toMatchObject({ status: 'error', message: 'Missing endpoint' });
  expect(await readOverviewSection('/api/v1/admin/dashboard', checkedOverview)).toMatchObject({
    status: 'error',
  });
});
