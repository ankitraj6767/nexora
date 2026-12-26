import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError, api } from '@/lib/api';
import { STAFF_MFA_COOKIE, readStaffMfa, setStaffMfa, staffMfaChallenge } from '@/lib/staff-mfa';
import { ACCESS_COOKIE, REFRESH_COOKIE } from '@/lib/session';
import {
  beginStaffPasskeySignIn,
  cancelStaffMfa,
  completeMfa,
  finishStaffPasskeySignIn,
  signIn,
} from './actions';

const state = vi.hoisted(() => {
  const values = new Map<string, string>();
  const set = vi.fn((name: string, value: string, _options: unknown) => {
    values.set(name, value);
  });
  const get = vi.fn((name: string) => (values.has(name) ? { value: values.get(name) } : undefined));
  const remove = vi.fn((arg: string | { name: string }) => {
    values.delete(typeof arg === 'string' ? arg : arg.name);
  });
  const jar = { set, get, delete: remove };
  return {
    values,
    set,
    get,
    remove,
    jar,
    redirect: vi.fn((_path: string) => {
      throw Error('NEXT_REDIRECT');
    }),
  };
});
vi.mock('next/headers', () => ({
  cookies: () => Promise.resolve(state.jar),
  headers: () => Promise.resolve(new Headers()),
}));
vi.mock('next/navigation', () => ({ redirect: state.redirect }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const ticket = 'synthetic-pending-mfa-ticket';
const tokens = { accessToken: 'synthetic-staff-access', refreshToken: 'synthetic-staff-refresh' };
const methods = ['webauthn', 'totp', 'recovery-code'];
const expiry = () => new Date(Date.now() + 240_000).toISOString();
const challenge = () => ({
  ticket,
  methods: ['webauthn', 'totp', 'recovery-code'] as ('webauthn' | 'totp' | 'recovery-code')[],
  expiresAt: expiry(),
  returnTo: '/users',
});
const authenticated = { status: 'AUTHENTICATED', tokens };
const passkeyOptions = {
  challenge: 'A'.repeat(43),
  rpId: 'localhost',
  timeoutMs: 120_000,
  allowCredentials: [{ id: 'AQID', transports: ['internal'] }],
  userVerification: 'required',
};
function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}
async function pending() {
  expect(await setStaffMfa(challenge())).toBe(true);
}
function expectNoSession() {
  expect(state.values.has(ACCESS_COOKIE)).toBe(false);
  expect(state.values.has(REFRESH_COOKIE)).toBe(false);
}
beforeEach(() => {
  vi.resetAllMocks();
  state.values.clear();
  state.set.mockImplementation((name, value) => {
    state.values.set(name, value);
  });
  state.get.mockImplementation((name) =>
    state.values.has(name) ? { value: state.values.get(name) } : undefined,
  );
  state.remove.mockImplementation((arg) => {
    state.values.delete(typeof arg === 'string' ? arg : arg.name);
  });
  state.redirect.mockImplementation(() => {
    throw Error('NEXT_REDIRECT');
  });
});

it('password succeeds into exact httpOnly Strict short-lived pending MFA metadata, no ticket or tokens in client state', async () => {
  vi.mocked(api).mockResolvedValueOnce({
    status: 'MFA_REQUIRED',
    mfa: { mfaTicket: ticket, methods, expiresAt: expiry() },
  });
  const result = await signIn(
    {},
    form({
      identifier: 'synthetic@example.test',
      password: ' synthetic password ',
      next: '/users',
    }),
  );
  expect(result).toEqual({ mfaRequired: true, methods });
  expect(JSON.stringify(result)).not.toContain(ticket);
  const stored = await readStaffMfa();
  expect(stored?.ticket).toBe(ticket);
  expect(stored?.returnTo).toBe('/users');
  expect(state.set.mock.calls[0]?.[0]).toBe(STAFF_MFA_COOKIE);
  const options = state.set.mock.calls[0]?.[2];
  expect(options).toMatchObject({ httpOnly: true, sameSite: 'strict', path: '/login' });
  expect((options as { maxAge: number }).maxAge).toBeLessThanOrEqual(300);
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/auth/login', {
    method: 'POST',
    anonymous: true,
    expectedStatus: 200,
    body: { identifier: 'synthetic@example.test', password: ' synthetic password ' },
  });
  expectNoSession();
});
it('device verification response never creates session or pending passkey', async () => {
  vi.mocked(api).mockResolvedValueOnce({
    status: 'DEVICE_VERIFICATION_REQUIRED',
    deviceVerification: { deviceTicket: 'synthetic-device' },
    tokens,
  });
  const result = await signIn({}, form({ identifier: 'synthetic', password: 'fixture' }));
  expect(result.error).toContain('device verification');
  expect(await readStaffMfa()).toBeNull();
  expectNoSession();
});
it('invalid or contradictory pending challenge cannot create either cookie', async () => {
  vi.mocked(api).mockResolvedValueOnce({
    status: 'MFA_REQUIRED',
    mfa: { mfaTicket: ticket, methods, expiresAt: expiry() },
    tokens,
  });
  expect(
    (await signIn({}, form({ identifier: 'synthetic', password: 'fixture' }))).error,
  ).toContain('could not be started');
  expect(await readStaffMfa()).toBeNull();
  expectNoSession();
});
it('ready password-only native session preserves existing safe same-origin navigation', async () => {
  vi.mocked(api).mockResolvedValueOnce(authenticated);
  await expect(
    signIn({}, form({ identifier: 'synthetic', password: 'fixture', next: '//foreign.example' })),
  ).rejects.toThrow('NEXT_REDIRECT');
  expect(state.redirect).toHaveBeenCalledExactlyOnceWith('/');
  expect(state.values.get(ACCESS_COOKIE)).toBe(tokens.accessToken);
  expect(state.values.get(REFRESH_COOKIE)).toBe(tokens.refreshToken);
});
it('pending MFA code remains functional and exact native session receipt clears the pending ticket', async () => {
  await pending();
  vi.mocked(api).mockResolvedValueOnce(authenticated);
  const result = await completeMfa({}, form({ code: ' 012345 ', mfaTicket: 'untrusted-field' }));
  expect(result).toEqual({ authenticated: true, redirectTo: '/users' });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/auth/mfa', {
    method: 'POST',
    anonymous: true,
    expectedStatus: 200,
    body: { mfaTicket: ticket, code: '012345' },
  });
  expect(await readStaffMfa()).toBeNull();
  expect(state.values.get(ACCESS_COOKIE)).toBe(tokens.accessToken);
  expect(state.values.get(REFRESH_COOKIE)).toBe(tokens.refreshToken);
  expect(JSON.stringify(result)).not.toContain(tokens.accessToken);
});
it('native wrong code retains the exact pending challenge without automatic repeat', async () => {
  await pending();
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(401, { error: { code: 'OTP_INVALID', message: 'Invalid code' } }, 'Invalid code'),
  );
  const result = await completeMfa({}, form({ code: '000000' }));
  expect(result).toMatchObject({ error: 'Invalid code', mfaRequired: true });
  expect(await readStaffMfa()).not.toBeNull();
  expect(api).toHaveBeenCalledTimes(1);
  expectNoSession();
});
it('passkey options require pending method and explicit current backend capability', async () => {
  await pending();
  vi.mocked(api)
    .mockResolvedValueOnce({ capabilities: { webauthn: true } })
    .mockResolvedValueOnce(passkeyOptions);
  expect(await beginStaffPasskeySignIn()).toEqual({ ok: true, options: passkeyOptions });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/meta/config', {
    anonymous: true,
    expectedStatus: 200,
  });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/auth/webauthn/assertion/options', {
    method: 'POST',
    anonymous: true,
    expectedStatus: 200,
    body: { mfaTicket: ticket },
  });
  expectNoSession();
});
it('disabled capability never calls assertion start', async () => {
  await pending();
  vi.mocked(api).mockResolvedValueOnce({ capabilities: { webauthn: false } });
  const result = await beginStaffPasskeySignIn();
  expect(result.ok).toBe(false);
  expect(api).toHaveBeenCalledOnce();
  expectNoSession();
});
it('invalid or weaker passkey options are never exposed to a ceremony', async () => {
  await pending();
  vi.mocked(api)
    .mockResolvedValueOnce({ capabilities: { webauthn: true } })
    .mockResolvedValueOnce({ ...passkeyOptions, userVerification: 'preferred' });
  const result = await beginStaffPasskeySignIn();
  expect(result.ok).toBe(false);
  expectNoSession();
});
it('passkey finish uses no client ticket, validates authenticated native200 receipt then returns only safe destination', async () => {
  await pending();
  vi.mocked(api).mockResolvedValueOnce(authenticated);
  const result = await finishStaffPasskeySignIn('synthetic signed assertion');
  expect(result).toEqual({ authenticated: true, redirectTo: '/users' });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/auth/webauthn/assertion', {
    method: 'POST',
    anonymous: true,
    expectedStatus: 200,
    body: { mfaTicket: ticket, response: 'synthetic signed assertion' },
  });
  expect(await readStaffMfa()).toBeNull();
  expect(state.values.get(ACCESS_COOKIE)).toBe(tokens.accessToken);
  expect(state.values.get(REFRESH_COOKIE)).toBe(tokens.refreshToken);
  expect(JSON.stringify(result)).not.toContain(tokens.refreshToken);
});
it.each([
  { status: 'MFA_REQUIRED', tokens },
  { status: 'AUTHENTICATED', tokens: { accessToken: 'only-one' } },
  { status: 'AUTHENTICATED', tokens, deviceVerification: { deviceTicket: 'unexpected' } },
  { status: 'AUTHENTICATED', tokens, mfa: { mfaTicket: ticket } },
])('contradictory session receipt never persists tokens (%#)', async (receipt) => {
  await pending();
  vi.mocked(api).mockResolvedValueOnce(receipt);
  const result = await finishStaffPasskeySignIn('synthetic assertion');
  expect(result.authenticated).toBeUndefined();
  expect(result.restartRequired).toBe(true);
  expectNoSession();
  expect(api).toHaveBeenCalledOnce();
});
it('partial staff cookie write does not imply successful sign-in or leave half a session', async () => {
  await pending();
  vi.mocked(api).mockResolvedValueOnce(authenticated);
  state.set.mockImplementation((name, value) => {
    if (name === REFRESH_COOKIE) throw Error('synthetic write failure');
    state.values.set(name, value);
  });
  const result = await finishStaffPasskeySignIn('synthetic assertion');
  expect(result.authenticated).toBeUndefined();
  expect(result.restartRequired).toBe(true);
  expectNoSession();
});
it('expired pending ticket, no passkey method or malformed assertion never calls factor endpoint', async () => {
  expect((await finishStaffPasskeySignIn('synthetic assertion')).restartRequired).toBe(true);
  const expired = staffMfaChallenge(ticket, methods, '2020-01-01T00:00:00Z', '/');
  expect(expired).toBeNull();
  expect(await setStaffMfa({ ...challenge(), methods: ['totp'] })).toBe(true);
  expect((await finishStaffPasskeySignIn('synthetic assertion')).error).toContain('No passkey');
  expect(await setStaffMfa(challenge())).toBe(true);
  expect((await finishStaffPasskeySignIn('')).error).toContain('usable response');
  expect(api).not.toHaveBeenCalled();
});
it.each([
  new TypeError('transport'),
  new ApiError(202, undefined, 'Unexpected success'),
  new ApiError(503, undefined, 'Unavailable'),
])(
  'uncertain spent assertion never automatically retries or claims a session (%s)',
  async (error) => {
    await pending();
    vi.mocked(api).mockRejectedValueOnce(error);
    const result = await finishStaffPasskeySignIn('synthetic assertion');
    expect(result.restartRequired).toBe(true);
    expect(result.authenticated).toBeUndefined();
    expect(await readStaffMfa()).toBeNull();
    expectNoSession();
    expect(api).toHaveBeenCalledOnce();
  },
);
it('explicit restart clears pending cookie and retains validated return path', async () => {
  await pending();
  expect(await cancelStaffMfa('//foreign.example')).toEqual({ redirectTo: '/login?next=%2Fusers' });
  expect(await readStaffMfa()).toBeNull();
  expect(api).not.toHaveBeenCalled();
});
