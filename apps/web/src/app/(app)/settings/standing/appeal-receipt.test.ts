import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { fileAppeal } from './appeal-actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/session', () => ({
  getAccessToken: vi.fn(() => Promise.resolve('synthetic-session')),
  getRefreshToken: vi.fn(() => Promise.resolve('must-not-refresh')),
  clearSession: vi.fn(),
  setSession: vi.fn(),
  toSessionTokens: vi.fn(),
}));

const decisionId = '00000000-0000-4000-8000-000000000001';
const official = {
  appealId: '019b9a5f-d320-7000-8000-000000000001',
  slaDeadline: '2027-01-05T03:04:05.123456Z',
};
const unconfirmed = {
  ok: false,
  error:
    'Could not confirm that your appeal was filed. Check Account Standing before trying again.',
};
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => vi.unstubAllGlobals());
const file = () => fileAppeal(decisionId, '  Synthetic statement  ', 'MISTAKE');

it('confirms exact created appeal and preserves opaque server deadline', async () => {
  fetchMock.mockResolvedValueOnce(Response.json(official, { status: 201 }));
  expect(await file()).toEqual({ ok: true, slaDeadline: official.slaDeadline });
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
  expect(revalidatePath).toHaveBeenCalledExactlyOnceWith('/settings/standing');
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
  expect(await file()).toEqual({
    ok: false,
    code: 'CONFLICT',
    error: 'This decision has already been appealed.',
  });
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('does not refresh and submit a second POST after a sign-in denial', async () => {
  fetchMock.mockResolvedValueOnce(
    Response.json({ error: { code: 'UNAUTHORIZED', message: 'Sign in again.' } }, { status: 401 }),
  );
  expect(await file()).toEqual({ ok: false, code: 'UNAUTHORIZED', error: 'Sign in again.' });
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('marks an interrupted network response unconfirmed without resubmitting the statement', async () => {
  fetchMock.mockRejectedValueOnce(new TypeError('interrupted'));
  expect(await file()).toEqual(unconfirmed);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});
