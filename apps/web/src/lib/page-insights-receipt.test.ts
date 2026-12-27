import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { reconcilePageFollowers } from '@/app/(app)/pages/[pageId]/page-manage-actions';
import {
  exactPageInsights,
  exactReconcileReceipt,
  pageInsightsScope,
  type PageInsightsScope,
} from './page-insights-receipt';
import type { PageInsights, PageView } from './types';
vi.mock('@/lib/api', async (real) => ({
  ...(await real<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));
const viewer = '11111111-1111-4111-8111-111111111111',
  pageId = '22222222-2222-4222-8222-222222222222',
  owner = '33333333-3333-4333-8333-333333333333';
const page = { id: pageId, ownerUserId: owner, viewerRole: 'ADMIN' } as PageView;
const scope: PageInsightsScope = {
  pageId,
  viewerId: viewer,
  ownerId: owner,
  role: 'ADMIN',
  days: 7,
};
const insights: PageInsights = {
  pageId,
  from: '2026-12-21T00:00:00Z',
  to: '2026-12-28T00:00:00Z',
  followerCount: 10,
  followersGained: 3,
  netGrowthOnly: true,
  series: Array.from({ length: 7 }, (_, i) => ({
    date: `2026-12-${21 + i}`,
    gained: i === 3 ? 3 : 0,
  })),
};
const unconfirmed = { ok: false, unconfirmed: true };
function reads(current = page) {
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockResolvedValueOnce(current);
}
beforeEach(() => vi.resetAllMocks());
it('reads exact current role and requested page/window, preserving analyst/editor', () => {
  expect(pageInsightsScope(page, pageId, viewer, 7)).toEqual(scope);
  expect(pageInsightsScope({ ...page, viewerRole: 'ANALYST' }, pageId, viewer, 7)).toEqual({
    ...scope,
    role: 'ANALYST',
  });
  expect(pageInsightsScope({ ...page, viewerRole: 'EDITOR' }, pageId, viewer, 28)).toEqual({
    ...scope,
    role: 'EDITOR',
    days: 28,
  });
  expect(pageInsightsScope({ ...page, viewerRole: undefined }, pageId, viewer, 7)).toBeNull();
  expect(pageInsightsScope(page, pageId, null, 7)).toBeNull();
});
it('requires exact UTC window, coherent gross totals and ordered dates; cannot fabricate a zero', () => {
  expect(exactPageInsights(insights, pageId, 7)).toEqual(insights);
  for (const raw of [
    undefined,
    { ...insights, pageId: owner },
    { ...insights, netGrowthOnly: false },
    { ...insights, followersGained: 0 },
    { ...insights, followerCount: -1 },
    { ...insights, to: '2026-12-29T00:00:00Z' },
    { ...insights, series: [] },
    { ...insights, series: [...insights.series].reverse() },
  ])
    expect(exactPageInsights(raw, pageId, 7)).toBeNull();
  expect(exactPageInsights(insights, pageId, 28)).toBeNull();
  expect(
    exactPageInsights(
      {
        ...insights,
        followersGained: 0,
        series: insights.series.map((p) => ({ ...p, gained: 0 })),
      },
      pageId,
      7,
    )?.followersGained,
  ).toBe(0);
});
it('only native int32 drift with exact alreadyCorrect agrees; no hidden count inference', () => {
  for (const [drift, alreadyCorrect] of [
    [0, true],
    [3, false],
    [-3, false],
  ] as const)
    expect(exactReconcileReceipt({ drift, alreadyCorrect })).toEqual({ drift, alreadyCorrect });
  for (const raw of [
    undefined,
    { drift: 0, alreadyCorrect: false },
    { drift: 1, alreadyCorrect: true },
    { drift: 1.5, alreadyCorrect: false },
    { drift: '0', alreadyCorrect: true },
    { drift: 2147483648, alreadyCorrect: false },
  ])
    expect(exactReconcileReceipt(raw)).toBeNull();
});
it('current exact admin native200 recount returns exact receipt, no inferred total or revalidate', async () => {
  reads();
  vi.mocked(api).mockResolvedValueOnce({ drift: -3, alreadyCorrect: false });
  expect(await reconcilePageFollowers(scope)).toEqual({
    ok: true,
    receipt: { drift: -3, alreadyCorrect: false },
  });
  expect(api).toHaveBeenCalledTimes(3);
  expect(api).toHaveBeenLastCalledWith(`/api/v1/pages/${pageId}/insights/reconcile`, {
    method: 'POST',
    expectedStatus: 200,
    rejectRedirect: true,
    noRetry: true,
  });
});
it('analyst/old actor/current demotion or ownership changes cannot recount', async () => {
  expect(await reconcilePageFollowers({ ...scope, role: 'ANALYST' })).toEqual(unconfirmed);
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce({ userId: owner });
  expect(await reconcilePageFollowers(scope)).toEqual(unconfirmed);
  expect(api).toHaveBeenCalledTimes(1);
  vi.resetAllMocks();
  reads({ ...page, viewerRole: 'EDITOR' });
  expect(await reconcilePageFollowers(scope)).toEqual(unconfirmed);
  expect(api).toHaveBeenCalledTimes(2);
  vi.resetAllMocks();
  reads({ ...page, ownerUserId: viewer });
  expect(await reconcilePageFollowers(scope)).toEqual(unconfirmed);
  expect(api).toHaveBeenCalledTimes(2);
});
it('malformed/lost or native refused receipt never claims correction or replays', async () => {
  reads();
  vi.mocked(api).mockResolvedValueOnce({ drift: 0, alreadyCorrect: false });
  expect(await reconcilePageFollowers(scope)).toEqual(unconfirmed);
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  reads();
  vi.mocked(api).mockRejectedValueOnce(new Error('lost'));
  expect(await reconcilePageFollowers(scope)).toEqual(unconfirmed);
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  reads();
  vi.mocked(api).mockRejectedValueOnce(new ApiError(403, undefined, 'denied'));
  expect(await reconcilePageFollowers(scope)).toEqual(unconfirmed);
  expect(api).toHaveBeenCalledTimes(3);
});
