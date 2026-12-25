import { beforeEach, expect, it, vi } from 'vitest';
import { api } from './api';
import { clearSession, getAccessToken, getRefreshToken, setSession } from './session';

vi.mock('./session', () => ({
  getAccessToken: vi.fn(),
  getRefreshToken: vi.fn(),
  setSession: vi.fn(),
  clearSession: vi.fn(),
}));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getAccessToken).mockResolvedValue('expired-access');
  vi.mocked(getRefreshToken).mockResolvedValue('old-refresh');
  vi.mocked(setSession).mockResolvedValue(true);
  vi.mocked(clearSession).mockResolvedValue(true);
});

function unauthorized(code = 'UNAUTHENTICATED') {
  return Response.json({ error: { code, message: 'Unauthorized' } }, { status: 401 });
}

it.each([429, 503])(
  'surfaces refresh response %i as retryable, not an expired session',
  async (status) => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(new Response(null, { status }));
    vi.stubGlobal('fetch', fetch);
    await expect(api('/api/v1/users/me')).rejects.toMatchObject({
      status: 503,
      code: 'DEPENDENCY_UNAVAILABLE',
    });
    expect(clearSession).not.toHaveBeenCalled();
    expect(setSession).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(2);
  },
);

it('does not turn a lost refresh response into a sign-out or retry the protected call', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(unauthorized())
    .mockRejectedValueOnce(new Error('temporary network failure'));
  vi.stubGlobal('fetch', fetch);
  await expect(api('/api/v1/users/me')).rejects.toMatchObject({ status: 503 });
  expect(clearSession).not.toHaveBeenCalled();
  expect(setSession).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1]?.[1]).toMatchObject({ redirect: 'error' });
});

it('preserves an explicit refusal and clears session only after native revocation', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(unauthorized())
    .mockResolvedValueOnce(unauthorized('SESSION_REVOKED'));
  vi.stubGlobal('fetch', fetch);
  await expect(api('/api/v1/users/me')).rejects.toMatchObject({ status: 401 });
  expect(clearSession).toHaveBeenCalledOnce();
  expect(setSession).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('retries the protected call exactly once with confirmed replacement credentials', async () => {
  vi.mocked(setSession).mockImplementation(({ accessToken }) => {
    vi.mocked(getAccessToken).mockResolvedValue(accessToken);
    return Promise.resolve(true);
  });
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(unauthorized())
    .mockResolvedValueOnce(
      Response.json({ accessToken: 'new-access', refreshToken: 'new-refresh' }),
    )
    .mockResolvedValueOnce(Response.json({ userId: 'synthetic-user' }));
  vi.stubGlobal('fetch', fetch);
  await expect(api('/api/v1/users/me')).resolves.toEqual({ userId: 'synthetic-user' });
  expect(setSession).toHaveBeenCalledExactlyOnceWith({
    accessToken: 'new-access',
    refreshToken: 'new-refresh',
  });
  expect(fetch.mock.calls[2]?.[1]).toMatchObject({
    headers: { Authorization: 'Bearer new-access' },
  });
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(clearSession).not.toHaveBeenCalled();
});

it('does not retry when a confirmed rotation cannot be persisted', async () => {
  vi.mocked(setSession).mockResolvedValue(false);
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(unauthorized())
    .mockResolvedValueOnce(
      Response.json({ accessToken: 'new-access', refreshToken: 'new-refresh' }),
    );
  vi.stubGlobal('fetch', fetch);
  await expect(api('/api/v1/users/me')).rejects.toMatchObject({ status: 503 });
  expect(setSession).toHaveBeenCalledOnce();
  expect(clearSession).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('still never refreshes an explicit credential rejection or noRetry mutation', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(unauthorized('INVALID_CREDENTIALS'))
    .mockResolvedValueOnce(unauthorized());
  vi.stubGlobal('fetch', fetch);
  await expect(
    api('/api/v1/auth/password/change', {
      method: 'POST',
      body: { currentPassword: 'synthetic-wrong', newPassword: 'synthetic-next' },
    }),
  ).rejects.toMatchObject({ status: 401 });
  await expect(
    api('/api/v1/users/me/deletion', { method: 'POST', noRetry: true }),
  ).rejects.toMatchObject({ status: 401 });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(clearSession).not.toHaveBeenCalled();
  expect(setSession).not.toHaveBeenCalled();
});
