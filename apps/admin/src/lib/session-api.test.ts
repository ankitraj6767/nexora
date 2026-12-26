import { beforeEach, describe, expect, it, vi } from 'vitest';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { api, redirectUnauthenticated, refreshHardwareSession } from './api';
import { tokenStaffStepUpScope } from './staff-step-up-scope';
import { REFRESH_UNAVAILABLE_HEADER } from './refresh-outcome';
import { clearSession, getAccessToken, getRefreshToken, setSession } from './session';

vi.mock('next/headers', () => ({
  headers: vi.fn(),
  cookies: vi.fn(() => Promise.resolve({ get: () => undefined })),
}));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('./session', () => ({
  getAccessToken: vi.fn(),
  getRefreshToken: vi.fn(),
  setSession: vi.fn(),
  clearSession: vi.fn(),
}));

const expired = () => Response.json({ error: { code: 'ACCESS_TOKEN_EXPIRED' } }, { status: 401 });
const revoked = () => Response.json({ error: { code: 'SESSION_REVOKED' } }, { status: 401 });

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(headers).mockResolvedValue(new Headers());
  vi.mocked(getAccessToken).mockResolvedValue('old-access');
  vi.mocked(getRefreshToken).mockResolvedValue('old-refresh');
  vi.mocked(setSession).mockResolvedValue(true);
  vi.mocked(clearSession).mockResolvedValue(true);
  vi.mocked(redirect).mockImplementation(() => {
    throw new Error('NEXT_REDIRECT');
  });
});

describe('session recovery in the authenticated BFF', () => {
  it('preserves retryable dependency failure rather than translating it into sign-out', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(expired())
      .mockResolvedValueOnce(
        Response.json({ error: { code: 'DEPENDENCY_UNAVAILABLE' } }, { status: 503 }),
      );
    vi.stubGlobal('fetch', fetchMock);

    await expect(api('/synthetic/read')).rejects.toMatchObject({
      status: 503,
      code: 'DEPENDENCY_UNAVAILABLE',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(clearSession).not.toHaveBeenCalled();
    expect(setSession).not.toHaveBeenCalled();
  });

  it('clears only after the refresh endpoint confirms native session revocation', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(expired()).mockResolvedValueOnce(revoked());
    vi.stubGlobal('fetch', fetchMock);
    await expect(api('/synthetic/read')).rejects.toMatchObject({
      status: 401,
      code: 'SESSION_REVOKED',
    });
    expect(clearSession).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not replay a rotation that middleware already attempted unsuccessfully', async () => {
    vi.mocked(headers).mockResolvedValue(new Headers({ [REFRESH_UNAVAILABLE_HEADER]: '1' }));
    const fetchMock = vi.fn().mockResolvedValueOnce(expired());
    vi.stubGlobal('fetch', fetchMock);

    await expect(api('/synthetic/read')).rejects.toMatchObject({ status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(clearSession).not.toHaveBeenCalled();
  });

  it('preserves a generic upstream 401 without a native session rejection', async () => {
    vi.mocked(getRefreshToken).mockResolvedValue(undefined);
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response('proxy refused', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(api('/synthetic/read')).rejects.toMatchObject({ status: 503 });
    expect(clearSession).not.toHaveBeenCalled();
  });

  it('retries the protected read once after a complete persisted credential pair', async () => {
    vi.mocked(getAccessToken)
      .mockResolvedValueOnce('old-access')
      .mockResolvedValueOnce('new-access');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(expired())
      .mockResolvedValueOnce(
        Response.json({ accessToken: 'new-access', refreshToken: 'new-refresh' }),
      )
      .mockResolvedValueOnce(Response.json({ value: 1 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(api('/synthetic/read')).resolves.toEqual({ value: 1 });
    expect(setSession).toHaveBeenCalledExactlyOnceWith({
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1]?.[1]).toHaveProperty('redirect', 'error');
    expect(fetchMock.mock.calls[2]?.[1]).toHaveProperty(
      'headers.Authorization',
      'Bearer new-access',
    );
  });

  it('does not retry the read if the replacement cookies could not be persisted', async () => {
    vi.mocked(setSession).mockResolvedValue(false);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(expired())
      .mockResolvedValueOnce(
        Response.json({ accessToken: 'new-access', refreshToken: 'new-refresh' }),
      );
    vi.stubGlobal('fetch', fetchMock);

    await expect(api('/synthetic/read')).rejects.toMatchObject({ status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(clearSession).not.toHaveBeenCalled();
  });

  it('does not resubmit a refused credential or rotate the session for a wrong authenticator', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ error: { code: 'OTP_INVALID' } }, { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      api('/synthetic/step-up', { method: 'POST', body: { code: '000000' } }),
    ).rejects.toMatchObject({ status: 401, code: 'OTP_INVALID' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('routes a stale cookie through the clearing handler and a fresh guest directly to sign-in', async () => {
    await expect(redirectUnauthenticated()).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenCalledExactlyOnceWith('/session/expired');
    vi.mocked(redirect).mockClear();
    vi.mocked(getAccessToken).mockResolvedValue(undefined);
    vi.mocked(getRefreshToken).mockResolvedValue(undefined);
    await expect(redirectUnauthenticated()).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenCalledExactlyOnceWith('/login');
  });

  it('opt-in exact receipt status rejects false 2xx and forbids redirect without affecting old callers', async () => {
    const response = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ value: 1 }, { status: 202 }))
      .mockResolvedValueOnce(Response.json({ value: 2 }, { status: 202 }))
      .mockResolvedValueOnce(Response.json({ value: 3 }, { status: 200 }));
    vi.stubGlobal('fetch', response);
    await expect(
      api('/synthetic/decision', { method: 'POST', expectedStatus: 200 }),
    ).rejects.toMatchObject({ status: 202 });
    expect(response.mock.calls[0]?.[1]).toHaveProperty('redirect', 'error');
    await expect(api('/synthetic/old')).resolves.toEqual({ value: 2 });
    expect(response.mock.calls[1]?.[1]).not.toHaveProperty('redirect');
    await expect(api('/synthetic/exact', { expectedStatus: 200 })).resolves.toEqual({ value: 3 });
  });

  it('opt-in exact receipt rejects a redirect with no automatic replay', async () => {
    const response = vi.fn().mockRejectedValueOnce(new TypeError('redirect mode is set to error'));
    vi.stubGlobal('fetch', response);
    await expect(
      api('/synthetic/decision', { method: 'POST', expectedStatus: 200 }),
    ).rejects.toThrow();
    expect(response).toHaveBeenCalledTimes(1);
    expect(response.mock.calls[0]?.[1]).toHaveProperty('redirect', 'error');
  });
  it('exact status alternatives distinguish native 204 from empty 200, without replay', async () => {
    const response = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(Response.json({ value: 1 }, { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 205 }));
    vi.stubGlobal('fetch', response);
    const options = { method: 'POST' as const, expectedStatuses: [200, 204] };
    await expect(api('/synthetic/claim', options)).resolves.toBeUndefined();
    await expect(api('/synthetic/claim', options)).rejects.toMatchObject({ status: 200 });
    await expect(api('/synthetic/claim', options)).resolves.toEqual({ value: 1 });
    await expect(api('/synthetic/claim', options)).rejects.toMatchObject({ status: 205 });
    expect(response).toHaveBeenCalledTimes(4);
    expect(response.mock.calls[0]?.[1]).toHaveProperty('redirect', 'error');
  });
  it('opt-in native status/body correlation rejects contradictory success without replay', async () => {
    const response = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ created: true }, { status: 201 }))
      .mockResolvedValueOnce(Response.json({ created: false }, { status: 200 }))
      .mockResolvedValueOnce(Response.json({ created: true }, { status: 200 }))
      .mockResolvedValueOnce(Response.json({ created: false }, { status: 201 }))
      .mockResolvedValueOnce(Response.json({}, { status: 201 }));
    vi.stubGlobal('fetch', response);
    const options = {
      method: 'POST' as const,
      expectedStatuses: [200, 201],
      expectedStatusForBody: (body: unknown) =>
        body && typeof body === 'object' && 'created' in body
          ? body.created === true
            ? 201
            : body.created === false
              ? 200
              : undefined
          : undefined,
    };
    await expect(api('/synthetic/case', options)).resolves.toEqual({ created: true });
    await expect(api('/synthetic/case', options)).resolves.toEqual({ created: false });
    await expect(api('/synthetic/case', options)).rejects.toMatchObject({ status: 200 });
    await expect(api('/synthetic/case', options)).rejects.toMatchObject({ status: 201 });
    await expect(api('/synthetic/case', options)).rejects.toMatchObject({ status: 201 });
    expect(response).toHaveBeenCalledTimes(5);
    expect(response.mock.calls[0]?.[1]).toHaveProperty('redirect', 'error');
  });
});

describe('exact same-session rotation after confirmed hardware factor', () => {
  const owner = '00000000-0000-4000-8000-000000000001',
    sid = '00000000-0000-4000-8000-000000000002',
    other = '00000000-0000-4000-8000-000000000003';
  function syntheticToken(userId: string, sessionId: string, amr: string[]) {
    return `e30.${Buffer.from(JSON.stringify({ sub: userId, sid: sessionId, amr })).toString('base64url')}.synthetic`;
  }
  function fixture() {
    let access = syntheticToken(owner, sid, ['pwd', 'otp']),
      refresh = 'synthetic-old-refresh';
    const scope = tokenStaffStepUpScope(access);
    if (!scope) throw Error('Synthetic scope missing');
    vi.mocked(getAccessToken).mockImplementation(() => Promise.resolve(access));
    vi.mocked(getRefreshToken).mockImplementation(() => Promise.resolve(refresh));
    vi.mocked(setSession).mockImplementation((tokens) => {
      access = tokens.accessToken;
      refresh = tokens.refreshToken;
      return Promise.resolve(true);
    });
    return {
      scope,
      replace: (a: string, r: string) => {
        access = a;
        refresh = r;
      },
      oldAccess: access,
      oldRefresh: refresh,
    };
  }
  it('current exact session and genuine changed pair with hardware claim persists both, no proof replay', async () => {
    const f = fixture();
    const tokens = {
      accessToken: syntheticToken(owner, sid, ['pwd', 'otp', 'webauthn']),
      refreshToken: 'synthetic-new-refresh',
    };
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json(tokens));
    vi.stubGlobal('fetch', fetchMock);
    expect(await refreshHardwareSession(f.scope)).toBe(true);
    expect(setSession).toHaveBeenCalledExactlyOnceWith(tokens);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[0]).toContain('/api/v1/auth/refresh');
    expect(fetchMock.mock.calls[0]?.[1]).toHaveProperty('redirect', 'error');
    expect(fetchMock.mock.calls[0]?.[1]).toHaveProperty(
      'body',
      JSON.stringify({ refreshToken: f.oldRefresh }),
    );
  });
  it.each([
    syntheticToken(other, sid, ['webauthn']),
    syntheticToken(owner, other, ['webauthn']),
    syntheticToken(owner, sid, ['pwd', 'otp']),
    'not-jwt',
  ])(
    'different scope or absent hardware claim never persists replacement %j',
    async (accessToken) => {
      const f = fixture();
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValueOnce(
            Response.json({ accessToken, refreshToken: 'synthetic-new-refresh' }),
          ),
      );
      expect(await refreshHardwareSession(f.scope)).toBe(false);
      expect(setSession).not.toHaveBeenCalled();
    },
  );
  it('same spent refresh token is not a confirmed rotation', async () => {
    const f = fixture();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        Response.json({
          accessToken: syntheticToken(owner, sid, ['webauthn']),
          refreshToken: f.oldRefresh,
        }),
      ),
    );
    expect(await refreshHardwareSession(f.scope)).toBe(false);
    expect(setSession).not.toHaveBeenCalled();
  });
  it('current account changed during refresh never overwrites its cookies', async () => {
    const f = fixture();
    const fetchMock = vi.fn().mockImplementationOnce(() => {
      f.replace(syntheticToken(other, other, ['pwd']), 'other-refresh');
      return Promise.resolve(
        Response.json({
          accessToken: syntheticToken(owner, sid, ['webauthn']),
          refreshToken: 'new-refresh',
        }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    expect(await refreshHardwareSession(f.scope)).toBe(false);
    expect(setSession).not.toHaveBeenCalled();
    expect(clearSession).not.toHaveBeenCalled();
  });
  it('cookie persistence or exact readback failure blocks success; no second attempt', async () => {
    const f = fixture();
    vi.mocked(setSession).mockResolvedValue(true);
    const fetchMock = vi.fn().mockResolvedValueOnce(
      Response.json({
        accessToken: syntheticToken(owner, sid, ['webauthn']),
        refreshToken: 'new-refresh',
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    expect(await refreshHardwareSession(f.scope)).toBe(false);
    expect(setSession).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();
  });
  it('unknown transport does not clear session or replay factor/rotation', async () => {
    const f = fixture();
    const fetchMock = vi.fn().mockRejectedValueOnce(new Error('offline'));
    vi.stubGlobal('fetch', fetchMock);
    expect(await refreshHardwareSession(f.scope)).toBe(false);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(clearSession).not.toHaveBeenCalled();
    expect(setSession).not.toHaveBeenCalled();
  });
  it('two same proof-scoped callers share one in-flight refresh, never replay a rotating token', async () => {
    const f = fixture();
    let deliver: (response: Response) => void = () => undefined;
    const fetchMock = vi.fn().mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        deliver = resolve;
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const first = refreshHardwareSession(f.scope);
    const second = refreshHardwareSession(f.scope);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    deliver(
      Response.json({
        accessToken: syntheticToken(owner, sid, ['webauthn']),
        refreshToken: 'synthetic-successor',
      }),
    );
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(setSession).toHaveBeenCalledOnce();
  });
  it('native revoked receipt for an old scope must not clear a newly switched session', async () => {
    const f = fixture();
    const fetchMock = vi.fn().mockImplementationOnce(() => {
      f.replace(syntheticToken(other, other, ['pwd']), 'other-refresh');
      return Promise.resolve(revoked());
    });
    vi.stubGlobal('fetch', fetchMock);
    expect(await refreshHardwareSession(f.scope)).toBe(false);
    expect(clearSession).not.toHaveBeenCalled();
  });
});
