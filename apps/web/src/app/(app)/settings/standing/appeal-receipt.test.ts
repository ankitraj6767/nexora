import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { fileAppeal } from './appeal-actions';
import { loadOwnStanding, loadOwnAppeals } from './standing-view';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';
vi.mock('./standing-view', async (original) => ({
  ...(await original<typeof import('./standing-view')>()),
  loadOwnStanding: vi.fn(),
  loadOwnAppeals: vi.fn(),
}));
vi.mock('../security/step-up-actions', () => ({ verifyCurrentStepUpScope: vi.fn() }));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/session', () => ({
  getAccessToken: vi.fn(() => Promise.resolve('synthetic-session')),
  getRefreshToken: vi.fn(() => Promise.resolve('must-not-refresh')),
  clearSession: vi.fn(),
  setSession: vi.fn(),
  toSessionTokens: vi.fn(),
}));

const decisionId = '00000000-0000-4000-8000-000000000001';
const enforcementId = '00000000-0000-4000-8000-000000000002';
const official = {
  appealId: '019b9a5f-d320-7000-8000-000000000001',
  slaDeadline: '2027-01-05T03:04:05.123456Z',
};
const unconfirmed = { ok: false, code: 'APPEAL_REVIEW' };
const mine = { ...official, decisionId, status: 'RECEIVED', createdAt: '2026-12-29T03:04:05Z' };
const standing = {
  activeStrikeWeight: 1,
  activeStrikes: 1,
  inGoodStanding: false,
  restrictions: [],
  notices: [
    { enforcementId, decisionId, action: 'WARNING', appealable: true, createdAt: mine.createdAt },
  ],
};
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadOwnStanding).mockReset().mockResolvedValue(standing);
  vi.mocked(loadOwnAppeals).mockReset().mockResolvedValueOnce([]).mockResolvedValue([mine]);
  vi.mocked(verifyCurrentStepUpScope).mockReset().mockResolvedValue({ ok: true });
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => vi.unstubAllGlobals());
const file = () =>
  fileAppeal(
    'fixture-owner',
    'fixture-binding',
    enforcementId,
    decisionId,
    '  Synthetic statement  ',
    'MISTAKE',
  );

it('confirms exact created appeal and preserves opaque server deadline', async () => {
  fetchMock.mockResolvedValueOnce(Response.json(official, { status: 201 }));
  expect(await file()).toEqual({ ok: true, ...official, decisionId });
  expect(loadOwnAppeals).toHaveBeenCalledTimes(2);
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('/api/v1/appeals'),
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({
        decisionId,
        statement: 'Synthetic statement',
        structuredReason: 'MISTAKE',
      }),
      redirect: 'error',
      cache: 'no-store',
    }),
  );
  expect(revalidatePath).not.toHaveBeenCalled();
});

it.each([
  null,
  {},
  { slaDeadline: official.slaDeadline },
  { ...official, appealId: '../another' },
  { ...official, slaDeadline: null },
  { ...official, slaDeadline: 'soon' },
  { ...official, slaDeadline: '2027-02-30T03:04:05Z' },
  { ...official, slaDeadline: '2027-01-05T24:00:00Z' },
])('leaves incomplete or invalid creation unconfirmed', async (body) => {
  fetchMock.mockResolvedValueOnce(Response.json(body, { status: 201 }));
  expect(await file()).toEqual(unconfirmed);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

const wrongResponse: ResponseInit[] = [
  { status: 200 },
  { status: 202 },
  { status: 206 },
  { status: 502 },
  { status: 201, headers: { 'content-type': 'text/plain' } },
  { status: 201, headers: { 'content-range': 'bytes 0-10/30' } },
];
it.each(wrongResponse)(
  'does not confirm a partial, proxy, or unexpected response',
  async (init) => {
    fetchMock.mockResolvedValueOnce(Response.json(official, init));
    expect(await file()).toEqual(unconfirmed);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);

it('does not convert an already-filed server conflict into success', async () => {
  fetchMock.mockResolvedValueOnce(
    Response.json(
      { error: { code: 'CONFLICT', message: 'This decision has already been appealed.' } },
      { status: 409 },
    ),
  );
  expect(await file()).toEqual(unconfirmed);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('does not refresh and submit a second POST after a sign-in denial', async () => {
  fetchMock.mockResolvedValueOnce(
    Response.json({ error: { code: 'UNAUTHORIZED', message: 'Sign in again.' } }, { status: 401 }),
  );
  expect(await file()).toEqual(unconfirmed);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('marks an interrupted network response unconfirmed without resubmitting the statement', async () => {
  fetchMock.mockRejectedValueOnce(new TypeError('interrupted'));
  expect(await file()).toEqual(unconfirmed);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('does not leave the exact owner/session gate for a stale view', async () => {
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValueOnce({ ok: false });
  expect(await file()).toEqual(unconfirmed);
  expect(loadOwnStanding).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});
it.each([
  { ...standing, notices: [] },
  { ...standing, notices: [{ ...standing.notices[0]!, appealable: false }] },
  { ...standing, notices: [{ ...standing.notices[0]!, decisionId: enforcementId }] },
])('does not file a missing or no longer appealable notice', async (receipt) => {
  vi.mocked(loadOwnStanding).mockResolvedValueOnce(receipt);
  expect(await file()).toEqual(unconfirmed);
  expect(fetchMock).not.toHaveBeenCalled();
});
it('does not file a decision that is already present in own history', async () => {
  vi.mocked(loadOwnAppeals).mockReset().mockResolvedValueOnce([mine]);
  expect(await file()).toEqual(unconfirmed);
  expect(fetchMock).not.toHaveBeenCalled();
});
it.each([
  [],
  [{ ...mine, decisionId: enforcementId }],
  [{ ...mine, slaDeadline: '2027-01-06T03:04:05.123456Z' }],
  [{ ...mine, status: 'UNKNOWN' }],
  null,
])('requires exact matching own readback after the native creation', async (rows) => {
  vi.mocked(loadOwnAppeals).mockReset().mockResolvedValueOnce([]).mockResolvedValueOnce(rows);
  fetchMock.mockResolvedValueOnce(Response.json(official, { status: 201 }));
  expect(await file()).toEqual(unconfirmed);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('does not silently truncate an over-limit statement or accept an unknown reason', async () => {
  expect(
    await fileAppeal(
      'fixture-owner',
      'fixture-binding',
      enforcementId,
      decisionId,
      'x'.repeat(2001),
    ),
  ).toMatchObject({ ok: false, code: 'APPEAL_INVALID_INPUT' });
  expect(
    await fileAppeal(
      'fixture-owner',
      'fixture-binding',
      enforcementId,
      decisionId,
      'synthetic',
      'UNKNOWN',
    ),
  ).toMatchObject({ ok: false, code: 'APPEAL_INVALID_INPUT' });
  expect(fetchMock).not.toHaveBeenCalled();
});

it('accepts only native microsecond persistence of the exact Java Instant and shows the durable deadline', async () => {
  const returned = { ...official, slaDeadline: '2027-01-05T03:04:05.123456789Z' };
  const persisted = { ...mine, slaDeadline: '2027-01-05T03:04:05.123457Z' };
  vi.mocked(loadOwnAppeals)
    .mockReset()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([persisted]);
  fetchMock.mockResolvedValueOnce(Response.json(returned, { status: 201 }));
  expect(await file()).toEqual({
    ok: true,
    appealId: official.appealId,
    decisionId,
    slaDeadline: persisted.slaDeadline,
  });
});
it('does not collapse distinct microsecond deadlines to a JS millisecond', async () => {
  vi.mocked(loadOwnAppeals)
    .mockReset()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ ...mine, slaDeadline: '2027-01-05T03:04:05.123457Z' }]);
  fetchMock.mockResolvedValueOnce(Response.json(official, { status: 201 }));
  expect(await file()).toEqual(unconfirmed);
});
