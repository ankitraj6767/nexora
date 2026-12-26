import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { analyticsScope } from '@/lib/analytics/scope';
import { ACCESS_COOKIE } from '@/lib/session';
import { POST } from './route';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: mocks.api,
}));
const origin = 'https://fixture.invalid';
const subject = '0195cbb9-ec7a-7501-b234-2ed90fd4c210';
const session = '0195cbb9-ec7a-7501-b234-2ed90fd4c211';
const other = '0195cbb9-ec7a-7501-b234-2ed90fd4c212';
function fixtureToken(sub = subject, sid = session) {
  return 'fixture.' + Buffer.from(JSON.stringify({ sub, sid })).toString('base64url') + '.fixture';
}
const token = fixtureToken();
const scope = analyticsScope(token);
const events = [
  {
    eventId: subject,
    name: 'post_opened',
    schemaVersion: 1,
    occurredAt: '2026-12-27T00:00:00.000Z',
    anonymousId: 'fixture',
    sessionId: session,
    context: { platform: 'web' },
    properties: { postId: 'fixture-post', source: 'feed' },
  },
];
function request(value: unknown, access?: string, site = origin) {
  const headers = new Headers({
    origin: site,
    'sec-fetch-site': 'same-origin',
    'content-type': 'application/json',
  });
  if (access) headers.set('cookie', ACCESS_COOKIE + '=' + access);
  return new NextRequest(origin + '/api/analytics', {
    method: 'POST',
    headers,
    body: JSON.stringify(value),
  });
}
beforeEach(() => {
  mocks.api.mockReset();
  mocks.api.mockResolvedValue({ accepted: 1 });
});

it('the one-way marker is stable across a refreshed same-session fixture and differs for another owner or session', () => {
  expect(scope).toMatch(/^as_[0-9a-f]{64}$/);
  expect(analyticsScope(token.replace('fixture.', 'different.'))).toBe(scope);
  expect(analyticsScope(fixtureToken(other, session))).not.toBe(scope);
  expect(analyticsScope(fixtureToken(subject, other))).not.toBe(scope);
  expect(analyticsScope('not-a-token')).toBeNull();
  expect(analyticsScope(undefined)).toBe('anonymous');
});

it('forwards only the existing backend event envelope with explicit no auth refresh, not the local scope marker', async () => {
  expect((await POST(request({ scope, events }, token))).status).toBe(204);
  expect(mocks.api).toHaveBeenCalledExactlyOnceWith('/api/v1/analytics/events', {
    method: 'POST',
    body: { events },
    expectedStatus: 202,
    noRetry: true,
    rejectRedirect: true,
    anonymous: false,
  });
});

it('discards stale, unbound, different-owner, different-session and invalid cookie batches without any backend call', async () => {
  for (const row of [
    request({ scope, events }, fixtureToken(other, session)),
    request({ scope, events }, fixtureToken(subject, other)),
    request({ events }, token),
    request({ scope: 'anonymous', events }, token),
    request({ scope, events }),
    request({ scope: null, events }, 'invalid'),
  ])
    expect((await POST(row)).status).toBe(204);
  expect((await POST(request({ scope, events }, token, 'https://other.invalid'))).status).toBe(403);
  expect(mocks.api).not.toHaveBeenCalled();
});

it('anonymous scope forwards only necessary events as anonymous without credentials', async () => {
  const necessary = { ...events[0], name: 'app_opened', properties: { coldStart: true } };
  expect((await POST(request({ scope: 'anonymous', events: [...events, necessary] }))).status).toBe(
    204,
  );
  expect(mocks.api).toHaveBeenCalledExactlyOnceWith('/api/v1/analytics/events', {
    method: 'POST',
    body: { events: [necessary] },
    expectedStatus: 202,
    noRetry: true,
    rejectRedirect: true,
    anonymous: true,
  });
});
