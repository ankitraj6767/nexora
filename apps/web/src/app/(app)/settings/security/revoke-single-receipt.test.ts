import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { revokeSession } from './security-actions';

vi.mock('./sessions/session-scope', () => ({
  verifySessionSelection: vi.fn(() => Promise.resolve(true)),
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

const sessionId = '00000000-0000-4000-8000-000000000001';
const unconfirmed = 'Could not confirm sign-out. Reload the device list before trying again.';
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

it('revalidates the device list only on the exact no-content receipt', async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
  expect(await revokeSession('fixture-owner', 'fixture-binding', sessionId)).toEqual({ ok: true });
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining(`/api/v1/auth/sessions/${sessionId}`),
    expect.objectContaining({ method: 'DELETE', cache: 'no-store' }),
  );
  expect(revalidatePath).toHaveBeenCalledExactlyOnceWith('/settings/security/sessions');
});

it.each([200, 202, 205, 206, 502])(
  'does not confirm status %s or repeat the write',
  async (status) => {
    fetchMock.mockResolvedValueOnce(new Response(status === 205 ? null : '{}', { status }));
    expect(await revokeSession('fixture-owner', 'fixture-binding', sessionId)).toEqual({
      ok: false,
      error: unconfirmed,
      code: 'SESSION_REVOCATION_UNCONFIRMED',
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);

it('preserves a known denial without refreshing or resending DELETE', async () => {
  fetchMock.mockResolvedValueOnce(
    Response.json({ error: { code: 'UNAUTHORIZED', message: 'Sign in again.' } }, { status: 401 }),
  );
  expect(await revokeSession('fixture-owner', 'fixture-binding', sessionId)).toEqual({
    ok: false,
    error: 'Sign in again.',
    code: 'UNAUTHORIZED',
  });
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('reports an uncertain transport result without a second DELETE', async () => {
  fetchMock.mockRejectedValueOnce(new TypeError('connection closed'));
  expect(await revokeSession('fixture-owner', 'fixture-binding', sessionId)).toEqual({
    ok: false,
    error: unconfirmed,
    code: 'SESSION_REVOCATION_UNCONFIRMED',
  });
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});
