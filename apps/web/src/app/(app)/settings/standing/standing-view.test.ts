import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readStanding, readOwnAppealRows, loadOwnStanding, loadOwnAppeals } from './standing-view';

vi.mock('@/lib/session', () => ({
  getAccessToken: () => Promise.resolve('synthetic-session'),
  getRefreshToken: () => Promise.resolve('not-used'),
  clearSession: vi.fn(),
  setSession: vi.fn(),
  toSessionTokens: vi.fn(),
}));
const decisionId = '00000000-0000-4000-8000-000000000001';
const enforcementId = '00000000-0000-4000-8000-000000000002';
const appealId = '00000000-0000-4000-8000-000000000003';
const time = '2026-12-25T09:00:00.123456Z';
const status = {
  activeStrikeWeight: 0,
  activeStrikes: 0,
  inGoodStanding: true,
  restrictions: [],
  notices: [],
};
const notice = { decisionId, enforcementId, createdAt: time, appealable: true, action: 'WARNING' };
const appeal = {
  appealId,
  decisionId,
  status: 'RECEIVED',
  createdAt: time,
  slaDeadline: '2027-01-01T09:00:00.123456Z',
};
const fetchMock = vi.fn<typeof fetch>();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());
it('accepts explicit good standing and exact received own notices', () => {
  expect(readStanding(status)).toEqual(status);
  expect(readStanding({ ...status, inGoodStanding: false, notices: [notice] })).toMatchObject({
    notices: [notice],
  });
});
it.each([
  { ...status, inGoodStanding: undefined },
  { ...status, activeStrikes: -1 },
  { ...status, notices: [{ ...notice, decisionId: null }] },
  { ...status, notices: [notice, notice] },
  { ...status, notices: [{ ...notice, createdAt: '2026-02-30T09:00:00Z' }] },
])('rejects malformed standing instead of treating it as empty', (value) =>
  expect(readStanding(value)).toBeNull(),
);
it('requires own history rows with unique exact IDs and meaningful dates', () => {
  expect(readOwnAppealRows([appeal])).toEqual([appeal]);
  expect(readOwnAppealRows([appeal, appeal])).toBeNull();
  expect(readOwnAppealRows([{ ...appeal, decisionId: 'invalid' }])).toBeNull();
  expect(readOwnAppealRows([{ ...appeal, slaDeadline: '2027-01-01T24:00:00Z' }])).toBeNull();
});
it('reads only complete bounded native own JSON and refuses unexpected transport', async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json(status, { headers: { 'content-range': 'bytes 0-10/50' } }))
    .mockResolvedValueOnce(Response.json([appeal]))
    .mockResolvedValueOnce(Response.json(status));
  expect(await loadOwnStanding()).toBeNull();
  expect(await loadOwnAppeals()).toEqual([appeal]);
  expect(await loadOwnStanding()).toEqual(status);
  expect(
    fetchMock.mock.calls.map(([path, options]) => {
      const url = new URL(
        typeof path === 'string' ? path : path instanceof URL ? path.href : path.url,
      );
      return [url.pathname + url.search, options?.method, options?.redirect];
    }),
  ).toEqual([
    ['/api/v1/account-status', 'GET', 'error'],
    ['/api/v1/appeals?limit=50', 'GET', 'error'],
    ['/api/v1/account-status', 'GET', 'error'],
  ]);
});
