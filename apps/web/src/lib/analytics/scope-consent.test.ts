import { beforeEach, expect, it, vi } from 'vitest';
import { readAnalyticsConsent } from './consent';
import { queueAnalyticsEvent } from './pending';
import { PENDING_EVENTS_COOKIE, readScopedPendingEvents } from './catalogue';
import { analyticsScope } from './scope';

const mocks = vi.hoisted(() => ({ api: vi.fn(), token: vi.fn(), get: vi.fn(), set: vi.fn() }));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  cache: (fn: unknown) => fn,
}));
vi.mock('@/lib/api', () => ({ api: mocks.api }));
vi.mock('@/lib/session', () => ({ getAccessToken: mocks.token, cookieSecure: () => true }));
vi.mock('next/headers', () => ({
  cookies: () => Promise.resolve({ get: mocks.get, set: mocks.set }),
}));
const sub = '0195cbb9-ec7a-7501-b234-2ed90fd4c210';
const sid = '0195cbb9-ec7a-7501-b234-2ed90fd4c211';
const token =
  'fixture.' + Buffer.from(JSON.stringify({ sub, sid })).toString('base64url') + '.fixture';
const scope = analyticsScope(token);
const row = { key: 'privacy.data.analytics_telemetry', value: 'true' };
function reply(value: unknown, headers = new Headers({ 'content-type': 'application/json' })) {
  mocks.api.mockImplementationOnce(
    (_path: string, options: { onHeaders: (headers: Headers) => void }) => {
      options.onHeaders(headers);
      return Promise.resolve(value);
    },
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.token.mockResolvedValue(token);
});
it('reads one bounded exact own consent projection without auth refresh and attaches only nonsecret scope', async () => {
  reply({ settings: [row], minor: false });
  expect(await readAnalyticsConsent()).toEqual({
    consent: 'granted',
    minor: false,
    signedIn: true,
    scope,
  });
  expect(mocks.api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/privacy/settings',
    expect.objectContaining({
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
      boundedJsonBytes: 65536,
    }),
  );
});
it.each([
  { settings: [row, row], minor: false },
  { settings: [row] },
  { settings: [{ ...row, value: 'false' }], minor: true },
  { settings: [], minor: false },
])(
  'fails closed or honors explicit refusal for an incomplete/ambiguous current consent projection %#',
  async (value) => {
    reply(value);
    expect(await readAnalyticsConsent()).toMatchObject({
      consent: 'denied',
      signedIn: true,
      scope,
    });
  },
);
it('partial or unavailable reading cannot grant consent, invalid token cannot collect, anonymous stays unknown', async () => {
  reply(
    { settings: [row], minor: false },
    new Headers({ 'content-type': 'application/json', 'content-range': 'bytes 0-10/100' }),
  );
  expect(await readAnalyticsConsent()).toMatchObject({ consent: 'denied', scope });
  mocks.api.mockRejectedValueOnce(new Error('synthetic unavailable'));
  expect(await readAnalyticsConsent()).toMatchObject({ consent: 'denied', scope });
  mocks.token.mockResolvedValueOnce('malformed');
  expect(await readAnalyticsConsent()).toEqual({
    consent: 'denied',
    minor: true,
    signedIn: true,
    scope: null,
  });
  mocks.token.mockResolvedValueOnce(undefined);
  expect(await readAnalyticsConsent()).toEqual({
    consent: 'unknown',
    minor: false,
    signedIn: false,
    scope: 'anonymous',
  });
  expect(mocks.api).toHaveBeenCalledTimes(2);
});

it('pending cookie keeps only same-scope records and never writes an invalid owner event', async () => {
  mocks.get.mockReturnValue({
    value: JSON.stringify([
      { name: 'registration_started', properties: { method: 'email' }, at: Date.now() - 3 },
      {
        scope: 'anonymous',
        name: 'registration_started',
        properties: { method: 'email' },
        at: Date.now() - 2,
      },
      {
        scope,
        name: 'registration_completed',
        properties: { method: 'password' },
        at: Date.now() - 1,
      },
    ]),
  });
  await queueAnalyticsEvent('login_completed', { method: 'password', mfaUsed: false });
  expect(mocks.set).toHaveBeenCalledTimes(1);
  const args = mocks.set.mock.calls[0];
  expect(args?.[0]).toBe(PENDING_EVENTS_COOKIE);
  const encoded = args?.[1] as string;
  const rows = JSON.parse(encoded) as { scope: string; name: string }[];
  expect(rows.map(({ scope, name }) => ({ scope, name }))).toEqual([
    { scope, name: 'registration_completed' },
    { scope, name: 'login_completed' },
  ]);
  expect(encoded).not.toContain(token);
  expect(encoded).not.toContain(sub);
  expect(encoded).not.toContain(sid);
  mocks.token.mockResolvedValueOnce('invalid');
  await queueAnalyticsEvent('login_completed', { method: 'password', mfaUsed: false });
  expect(mocks.set).toHaveBeenCalledTimes(1);
});

it('consumer drops old/unbound/foreign/future records and retains only exact owner scalar event properties', () => {
  const now = 1000000;
  const event = {
    scope,
    name: 'login_completed',
    properties: { method: 'password', mfaUsed: false, foreign: { raw: 'discarded' } },
    at: now - 1,
  };
  const raw = JSON.stringify([
    { ...event, scope: undefined },
    { ...event, scope: 'anonymous' },
    { ...event, at: now + 1 },
    { ...event, at: now - 600000 },
    event,
  ]);
  expect(readScopedPendingEvents(raw, scope, now)).toEqual([
    {
      scope,
      name: 'login_completed',
      properties: { method: 'password', mfaUsed: false },
      at: now - 1,
    },
  ]);
  expect(readScopedPendingEvents(raw, null, now)).toEqual([]);
});
