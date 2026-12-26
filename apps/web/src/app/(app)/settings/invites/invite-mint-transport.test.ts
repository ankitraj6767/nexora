import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { createInvite } from './invite-actions';

vi.mock('../security/step-up-actions', () => ({
  verifyCurrentStepUpScope: () => Promise.resolve({ ok: true }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));
vi.mock('@/lib/seo', () => ({ absoluteUrl: (path: string) => `https://fixture.invalid${path}` }));
vi.mock('@/lib/session', () => ({
  getAccessToken: vi.fn(() => Promise.resolve('synthetic-session')),
  getRefreshToken: vi.fn(() => Promise.resolve('must-not-refresh')),
  clearSession: vi.fn(),
  setSession: vi.fn(),
  toSessionTokens: vi.fn(),
}));

const http = vi.fn<typeof fetch>();
const token = 'SyntheticInviteToken00';
const invite = {
  id: '00000000-0000-4000-8000-000000000001',
  maxUses: 5,
  useCount: 0,
  status: 'ACTIVE',
  createdAt: '2026-12-09T02:01:00Z',
};
const mint = () => createInvite('owner', 'binding', { maxUses: 5 });
const uncertain = { ok: false, error: 'invites.createUnconfirmed', code: 'UNCONFIRMED' };
const created = (body = { token, invite }) => Response.json(body, { status: 201 });

beforeEach(() => {
  vi.clearAllMocks();
  http.mockReset();
  vi.stubGlobal('fetch', http);
});
afterEach(() => vi.unstubAllGlobals());

it('returns exactly one usable link after a complete native 201 receipt', async () => {
  http.mockResolvedValueOnce(created());
  expect(await mint()).toEqual({ ok: true, invite, url: `https://fixture.invalid/join/${token}` });
  expect(http).toHaveBeenCalledTimes(1);
  expect(http).toHaveBeenCalledWith(
    expect.stringContaining('/api/v1/invites'),
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ maxUses: 5 }),
      redirect: 'error',
    }),
  );
});

it.each([
  () => Response.json({ token, invite }),
  () =>
    Response.json(
      { token, invite },
      { status: 201, headers: { 'Content-Range': 'bytes 0-99/200' } },
    ),
  () =>
    new Response(JSON.stringify({ token, invite }), {
      status: 201,
      headers: { 'Content-Type': 'text/plain' },
    }),
  () => created({ token: 'not-a-minted-token', invite }),
  () => created({ token, invite: { ...invite, maxUses: 10 } }),
  () => created({ token, invite: { ...invite, useCount: 1 } }),
  () => created({ token, invite: { ...invite, status: 'REVOKED' } }),
  () => created({ token, invite: { ...invite, id: 'not-a-record' } }),
])(
  'never exposes a link or resends when the receipt is incomplete or mismatched',
  async (receipt) => {
    http.mockResolvedValueOnce(receipt());
    expect(await mint()).toEqual(uncertain);
    expect(http).toHaveBeenCalledTimes(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);

it('binds the returned expiry to the one requested', async () => {
  http.mockImplementationOnce((_url, options) => {
    if (typeof options?.body !== 'string') throw new Error('Expected JSON mint payload');
    const body: unknown = JSON.parse(options.body);
    if (
      !body ||
      typeof body !== 'object' ||
      !('expiresAt' in body) ||
      typeof body.expiresAt !== 'string'
    )
      throw new Error('Expected a chosen expiry');
    const expected = { token, invite: { ...invite, expiresAt: body.expiresAt } };
    return Promise.resolve(created(expected));
  });
  expect(await createInvite('owner', 'binding', { maxUses: 5, expiresInDays: 1 })).toMatchObject({
    ok: true,
  });
  http.mockResolvedValueOnce(created());
  expect(await createInvite('owner', 'binding', { maxUses: 5, expiresInDays: 1 })).toEqual(
    uncertain,
  );
  expect(http).toHaveBeenCalledTimes(2);
});

it('does not refresh or repeat the one-time mint after a 401, and keeps the native 429 response', async () => {
  http.mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect(await mint()).toMatchObject({ ok: false, code: 'UNCONFIRMED' });
  expect(http).toHaveBeenCalledTimes(1);
  http.mockResolvedValueOnce(new Response(null, { status: 429 }));
  expect(await mint()).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
  expect(http).toHaveBeenCalledTimes(2);
});
