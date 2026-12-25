import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { changePassword } from './security-actions';

vi.mock('./step-up-actions', () => ({
  verifyCurrentStepUpScope: vi.fn(() => Promise.resolve({ ok: true })),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/session', () => ({
  getAccessToken: vi.fn(() => Promise.resolve('synthetic-session')),
  getRefreshToken: vi.fn(() => Promise.resolve('must-not-refresh')),
  clearSession: vi.fn(),
  setSession: vi.fn(),
  toSessionTokens: vi.fn(),
}));

const fetchMock = vi.fn<typeof fetch>();
const oldPassword = 'only-a-synthetic-old-value';
const newPassword = 'only-a-synthetic-new-value';
const submit = () => changePassword('fixture-owner', 'fixture-binding', oldPassword, newPassword);
const unconfirmed = {
  ok: false,
  code: 'PASSWORD_CHANGE_UNCONFIRMED',
  error: 'Could not confirm your password change. Check that you can sign in before trying again.',
};

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

it.each([0, 4, 2_147_483_647])(
  'confirms an exact receipt with %s ended sessions',
  async (otherSessionsEnded) => {
    fetchMock.mockResolvedValueOnce(Response.json({ otherSessionsEnded }));
    expect(await submit()).toEqual({ ok: true, otherSessionsEnded });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('/api/v1/auth/password/change'),
      expect.objectContaining({ method: 'POST', redirect: 'error', cache: 'no-store' }),
    );
    expect(revalidatePath).toHaveBeenCalledExactlyOnceWith('/settings/security');
  },
);

it.each([
  null,
  {},
  { otherSessionsEnded: -1 },
  { otherSessionsEnded: 1.5 },
  { otherSessionsEnded: '0' },
  { otherSessionsEnded: 2_147_483_648 },
])('does not confirm a missing or invalid session count', async (body) => {
  fetchMock.mockResolvedValueOnce(Response.json(body));
  expect(await submit()).toEqual(unconfirmed);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

const incompleteReceipts: ResponseInit[] = [
  { status: 202 },
  { status: 206 },
  { status: 200, headers: { 'content-type': 'text/plain' } },
  { status: 200, headers: { 'content-range': 'bytes 0-16/70' } },
  { status: 502 },
];

it.each(incompleteReceipts)(
  'does not confirm an incomplete or unexpected response',
  async (init) => {
    fetchMock.mockResolvedValueOnce(Response.json({ otherSessionsEnded: 1 }, init));
    expect(await submit()).toEqual(unconfirmed);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);

it.each([204, 205])('does not confirm an empty %s', async (status) => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status }));
  expect(await submit()).toEqual(unconfirmed);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('does not follow a redirect or show a transport failure as success', async () => {
  fetchMock.mockRejectedValueOnce(new TypeError('connection or redirect refused'));
  expect(await submit()).toEqual(unconfirmed);
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    expect.any(String),
    expect.objectContaining({ redirect: 'error' }),
  );
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('returns a verified wrong-current-password response unchanged', async () => {
  fetchMock.mockResolvedValueOnce(
    Response.json(
      { error: { code: 'INVALID_CREDENTIALS', message: 'Current password is incorrect.' } },
      { status: 401 },
    ),
  );
  expect(await submit()).toEqual({
    ok: false,
    code: 'INVALID_CREDENTIALS',
    error: 'Current password is incorrect.',
  });
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('does not use a 401 to refresh and replay this password change', async () => {
  fetchMock.mockResolvedValueOnce(
    Response.json({ error: { code: 'UNAUTHORIZED', message: 'Sign in again.' } }, { status: 401 }),
  );
  expect(await submit()).toEqual({ ok: false, code: 'UNAUTHORIZED', error: 'Sign in again.' });
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('does not send a write with an empty current password', async () => {
  expect((await changePassword('fixture-owner', 'fixture-binding', '', newPassword)).ok).toBe(
    false,
  );
  expect(fetchMock).not.toHaveBeenCalled();
  expect(revalidatePath).not.toHaveBeenCalled();
});
