import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { removeTotp } from './security-actions';

vi.mock('./step-up-actions', () => ({
  verifyCurrentStepUpScope: vi.fn(() => Promise.resolve({ ok: true })),
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/session', () => ({
  getAccessToken: vi.fn(() => Promise.resolve('synthetic-session')),
  getRefreshToken: vi.fn(() => Promise.resolve('must-not-refresh')),
  clearSession: vi.fn(),
  setSession: vi.fn(),
  toSessionTokens: vi.fn(),
}));

const fetchMock = vi.fn<typeof fetch>();
const unconfirmed = {
  ok: false,
  code: 'TOTP_MUTATION_UNCONFIRMED',
  error: 'Could not confirm your authenticator change. Reload this page before trying again.',
};

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

it('confirms removal only on the server’s complete 204 receipt', async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
  expect(await removeTotp('fixture-owner', 'fixture-binding')).toEqual({ ok: true });
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('/api/v1/auth/mfa/totp'),
    expect.objectContaining({ method: 'DELETE', redirect: 'error', cache: 'no-store' }),
  );
  expect(revalidatePath).toHaveBeenCalledExactlyOnceWith('/settings/security');
});

it.each([200, 202, 205, 206, 502])('does not report removal on status %s', async (status) => {
  fetchMock.mockResolvedValue(new Response(status === 205 ? null : '{}', { status }));
  expect(await removeTotp('fixture-owner', 'fixture-binding')).toEqual(unconfirmed);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('does not interpret a ranged 204 as removal', async () => {
  fetchMock.mockResolvedValueOnce(
    new Response(null, { status: 204, headers: { 'content-range': 'bytes 0-1/3' } }),
  );
  expect(await removeTotp('fixture-owner', 'fixture-binding')).toEqual(unconfirmed);
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('does not repeat the mutation after an interrupted response', async () => {
  fetchMock.mockRejectedValue(new TypeError('interrupted'));
  expect(await removeTotp('fixture-owner', 'fixture-binding')).toEqual(unconfirmed);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('preserves the server step-up requirement without auto-refresh or redoing the mutation', async () => {
  fetchMock.mockResolvedValue(
    Response.json(
      { error: { code: 'STEP_UP_REQUIRED', message: 'Confirm it’s you.' } },
      { status: 403 },
    ),
  );
  expect(await removeTotp('fixture-owner', 'fixture-binding')).toEqual({
    ok: false,
    code: 'STEP_UP_REQUIRED',
    error: 'Confirm it’s you.',
  });
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});
