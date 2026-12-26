import { beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { createInvite, revokeInvite } from './invite-actions';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';
import { recoverOwnedInviteList } from './invite-readback';

vi.mock('../security/step-up-actions', () => ({ verifyCurrentStepUpScope: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));
vi.mock('@/lib/seo', () => ({ absoluteUrl: (path: string) => `https://fixture.invalid${path}` }));

const ownerId = '00000000-0000-4000-8000-000000000002';
const invite = {
  id: '00000000-0000-4000-8000-000000000001',
  maxUses: 5,
  useCount: 0,
  status: 'ACTIVE',
  createdAt: '2026-12-01T00:00:00Z',
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValue({ ok: true });
});

it('returns the one-time mint result without waiting on listing or triggering route revalidation', async () => {
  vi.mocked(api).mockImplementationOnce((_path, options) => {
    options?.onHeaders?.(new Headers({ 'Content-Type': 'application/json' }));
    return Promise.resolve({ token: 'SyntheticInviteToken00', invite });
  });
  const result = await createInvite(ownerId, 'binding', { maxUses: 5 });
  expect(result).toMatchObject({ ok: true, invite });
  expect(result.url).toBe('https://fixture.invalid/join/SyntheticInviteToken00');
  expect(api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/invites',
    expect.objectContaining({
      method: 'POST',
      body: { maxUses: 5 },
      expectedStatus: 201,
      noRetry: true,
      rejectRedirect: true,
    }),
  );
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('refreshes only the exact previously rendered owner and minted ID, without returning secret fields', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: ownerId })
    .mockResolvedValueOnce({
      items: [{ ...invite, url: 'bad-injected-url', token: 'bad-injected-token' }],
      nextCursor: 'next',
      url: 'bad-injected-url',
      token: 'bad-injected-token',
    });
  const result = await recoverOwnedInviteList(ownerId, invite.id);
  expect(result).toMatchObject({ items: [invite], nextCursor: 'next' });
  expect(JSON.stringify(result)).not.toContain('bad-injected');
  const [path, options] = vi.mocked(api).mock.calls[0]!;
  expect(path).toBe('/api/v1/users/me');
  expect(options?.noRetry).toBe(true);
  expect(options?.signal).toBeInstanceOf(AbortSignal);
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/invites?limit=20', options);
  expect(api).toHaveBeenCalledTimes(2);
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('fails before the owned list GET after an ordinary account change, or when identity is unavailable', async () => {
  for (const state of [{ userId: '00000000-0000-4000-8000-000000000003' }, undefined]) {
    vi.mocked(api).mockReset().mockResolvedValueOnce(state);
    expect(await recoverOwnedInviteList(ownerId, invite.id)).toBeNull();
    expect(api).toHaveBeenCalledTimes(1);
    const [path, options] = vi.mocked(api).mock.calls[0]!;
    expect(path).toBe('/api/v1/users/me');
    expect(options?.noRetry).toBe(true);
    expect(options?.signal).toBeInstanceOf(AbortSignal);
  }
  vi.mocked(api).mockReset();
  expect(await recoverOwnedInviteList(null, invite.id)).toBeNull();
  expect(await recoverOwnedInviteList(ownerId, 'not-an-invite')).toBeNull();
  expect(api).not.toHaveBeenCalled();
});

it('returns no list on an unavailable read or a canonical list omitting the exact mint', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: ownerId })
    .mockRejectedValueOnce(new Error('unavailable'));
  expect(await recoverOwnedInviteList(ownerId, invite.id)).toBeNull();
  vi.mocked(api).mockResolvedValueOnce({ userId: ownerId }).mockResolvedValueOnce({ items: [] });
  expect(await recoverOwnedInviteList(ownerId, invite.id)).toBeNull();
  expect(api).toHaveBeenCalledTimes(4);
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('requires exact owner, 204 revocation, and complete own cursor readback; never revalidates', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce((_path, opts) => {
      opts?.onHeaders?.(new Headers({ 'content-type': 'application/json' }));
      return Promise.resolve({
        items: [{ ...invite, status: 'REVOKED', revokedAt: '2026-12-02T00:00:00Z' }],
      });
    });
  expect(await revokeInvite(ownerId, 'binding', invite.id, 'opaque+cursor=')).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(1, `/api/v1/invites/${invite.id}`, {
    method: 'DELETE',
    expectedStatus: 204,
    noRetry: true,
    rejectRedirect: true,
  });
  expect(api).toHaveBeenNthCalledWith(
    2,
    '/api/v1/invites?limit=20&cursor=opaque%2Bcursor%3D',
    expect.objectContaining({ expectedStatus: 200, noRetry: true, rejectRedirect: true }),
  );
  expect(verifyCurrentStepUpScope).toHaveBeenCalledTimes(2);
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('does not mint or revoke on a stale owner', async () => {
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValue({ ok: false });
  expect(await createInvite(ownerId, 'binding', { maxUses: 5 })).toMatchObject({
    ok: false,
    code: 'UNCONFIRMED',
  });
  expect(await revokeInvite(ownerId, 'binding', invite.id)).toMatchObject({
    ok: false,
    code: 'UNCONFIRMED',
  });
  expect(api).not.toHaveBeenCalled();
});

it('withholds an exact minted link when the post-receipt owner is no longer current', async () => {
  vi.mocked(verifyCurrentStepUpScope)
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: false });
  vi.mocked(api).mockImplementationOnce((_path, options) => {
    options?.onHeaders?.(new Headers({ 'content-type': 'application/json' }));
    return Promise.resolve({ token: 'SyntheticInviteToken00', invite });
  });
  expect(await createInvite(ownerId, 'binding', { maxUses: 5 })).toEqual({
    ok: false,
    error: 'invites.createUnconfirmed',
    code: 'UNCONFIRMED',
  });
  expect(api).toHaveBeenCalledTimes(1);
});

it('never acknowledges an unconfirmed revocation from another 2xx or a denied request', async () => {
  for (const status of [200, 202, 205, 403, 404]) {
    vi.mocked(api)
      .mockClear()
      .mockRejectedValueOnce(new ApiError(status, undefined, 'unconfirmed'));
    expect(await revokeInvite(ownerId, 'binding', invite.id)).toMatchObject({ ok: false });
    expect(api).toHaveBeenCalledExactlyOnceWith(`/api/v1/invites/${invite.id}`, {
      method: 'DELETE',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  }
});

it.each([
  [],
  [invite],
  [{ ...invite, status: 'REVOKED' }],
  [
    {
      ...invite,
      id: '22222222-2222-4222-8222-222222222222',
      status: 'REVOKED',
      revokedAt: '2026-12-02T00:00:00Z',
    },
  ],
])('does not confirm absent or mismatched owner readback', async (...items) => {
  vi.mocked(api)
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce((_path, options) => {
      options?.onHeaders?.(new Headers({ 'content-type': 'application/json' }));
      return Promise.resolve({ items });
    });
  expect(await revokeInvite(ownerId, 'binding', invite.id)).toMatchObject({
    ok: false,
    code: 'UNCONFIRMED',
  });
  expect(api).toHaveBeenCalledTimes(2);
});

it('treats failed readback after the confirmed DELETE as uncertainty, never as a repeatable denial', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new ApiError(404, undefined, 'Not found'));
  expect(await revokeInvite(ownerId, 'binding', invite.id)).toMatchObject({
    ok: false,
    code: 'UNCONFIRMED',
  });
  expect(api).toHaveBeenCalledTimes(2);
});
it('does not dispatch a revoke from an invalid cursor shape', async () => {
  expect(await revokeInvite(ownerId, 'binding', invite.id, 'x'.repeat(4097))).toMatchObject({
    ok: false,
    code: 'UNCONFIRMED',
  });
  expect(api).not.toHaveBeenCalled();
});
