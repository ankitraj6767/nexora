import { beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { disconnect } from './security-actions';
vi.mock('./step-up-actions', () => ({
  verifyCurrentStepUpScope: vi.fn(() => Promise.resolve({ ok: true })),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const row = (provider: string) => ({
  provider: provider.toUpperCase(),
  linkedAt: '2026-12-25T00:00:00.123456Z',
  email: null,
});
const previous = (provider: string) => JSON.stringify([provider, row(provider).linkedAt, null]);
const status = (provider: string) => ({
  providers: [provider.toUpperCase()],
  connected: [row(provider)],
  confirmWith: 'password',
  hasPassword: true,
});
function whole(value: unknown, headers = new Headers({ 'content-type': 'application/json' })) {
  return (_path: string, options?: Parameters<typeof api>[1]) => {
    options?.onHeaders?.(headers);
    return Promise.resolve(value as never);
  };
}
const gone = (provider: string) => ({ ...status(provider), connected: [] });
beforeEach(() => vi.resetAllMocks());
it('confirms only the native empty 204 unlink without competing Flight invalidation or automatic replay', async () => {
  vi.mocked(api)
    .mockImplementationOnce(whole(status('google')))
    .mockImplementationOnce((_path, options) => {
      options?.onHeaders?.(new Headers());
      return Promise.resolve(undefined);
    })
    .mockImplementationOnce(whole(gone('google')));
  expect(
    await disconnect(
      'fixture-owner',
      'fixture-binding',
      'google',
      previous('google'),
      'fixture-password',
    ),
  ).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/auth/oauth/google/unlink', {
    method: 'POST',
    body: { currentPassword: 'fixture-password', expectedLinkedAt: row('google').linkedAt },
    expectedStatus: 204,
    noRetry: true,
    rejectRedirect: true,
    onHeaders: vi.mocked(api).mock.calls[1]?.[1]?.onHeaders,
  });
  expect(api).toHaveBeenCalledTimes(3);
  expect(revalidatePath).not.toHaveBeenCalled();
});
it.each([200, 202, 408, 503])(
  'keeps an ambiguous HTTP %s unlink unconfirmed',
  async (httpStatus) => {
    vi.mocked(api)
      .mockImplementationOnce(whole(status('google')))
      .mockRejectedValueOnce(new ApiError(httpStatus, undefined, 'Unconfirmed'));
    expect(
      await disconnect('fixture-owner', 'fixture-binding', 'google', previous('google'), undefined),
    ).toEqual({ ok: false, code: 'UNLINK_UNCONFIRMED' });
    expect(api).toHaveBeenCalledTimes(2);
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);
it('retains a real step-up challenge rather than treating it as a disconnected provider', async () => {
  vi.mocked(api)
    .mockImplementationOnce(whole(status('apple')))
    .mockRejectedValueOnce(
      new ApiError(
        403,
        { error: { code: 'STEP_UP_REQUIRED', message: 'Confirm your identity' } },
        '',
      ),
    );
  expect(
    await disconnect('fixture-owner', 'fixture-binding', 'apple', previous('apple'), undefined),
  ).toEqual({
    ok: false,
    code: 'STEP_UP_REQUIRED',
    error: 'Confirm your identity',
  });
  expect(api).toHaveBeenCalledTimes(2);
});

const conflict = new ApiError(
  409,
  { error: { code: 'CONFLICT', message: 'Set a password first.' } },
  'Conflict',
);
const unlink = () =>
  disconnect('fixture-owner', 'fixture-binding', 'google', previous('google'), undefined);
it('preserves the native last-sign-in conflict on the exact unchanged row without replay', async () => {
  vi.mocked(api)
    .mockImplementationOnce(whole(status('google')))
    .mockRejectedValueOnce(conflict)
    .mockImplementationOnce(whole(status('google')));
  expect(await unlink()).toEqual({ ok: false, code: 'CONFLICT', error: 'Set a password first.' });
  expect(vi.mocked(api).mock.calls.filter(([, option]) => option?.method === 'POST')).toHaveLength(
    1,
  );
});
it('retires a conditional conflict when the same provider’s exact timestamp changed', async () => {
  vi.mocked(api)
    .mockImplementationOnce(whole(status('google')))
    .mockRejectedValueOnce(conflict)
    .mockImplementationOnce(
      whole({
        ...status('google'),
        connected: [{ ...row('google'), linkedAt: '2026-12-25T00:00:00.123457Z' }],
      }),
    );
  expect(await unlink()).toEqual({ ok: false, code: 'LINK_STATE_CHANGED' });
  expect(vi.mocked(api).mock.calls.filter(([, option]) => option?.method === 'POST')).toHaveLength(
    1,
  );
});
it.each([status('google'), null])(
  'does not claim disconnect when post-204 own list is linked or unreadable',
  async (after) => {
    vi.mocked(api)
      .mockImplementationOnce(whole(status('google')))
      .mockImplementationOnce(whole(undefined, new Headers()))
      .mockImplementationOnce(whole(after));
    expect(await unlink()).toEqual({ ok: false, code: 'UNLINK_UNCONFIRMED' });
    expect(
      vi.mocked(api).mock.calls.filter(([, option]) => option?.method === 'POST'),
    ).toHaveLength(1);
  },
);
it('does not treat partial current provider status as matching the rendered link', async () => {
  vi.mocked(api).mockImplementationOnce(
    whole(
      status('google'),
      new Headers({ 'content-type': 'application/json', 'content-range': 'bytes 0-3/10' }),
    ),
  );
  expect(await unlink()).toEqual({ ok: false, code: 'LINK_STATE_CHANGED' });
  expect(api).toHaveBeenCalledTimes(1);
});
it('refuses an invalid opaque version instead of normalizing it into another link', async () => {
  const malformed = { ...row('google'), linkedAt: '2026-02-30T00:00:00Z' };
  vi.mocked(api).mockImplementationOnce(whole({ ...status('google'), connected: [malformed] }));
  expect(
    await disconnect(
      'fixture-owner',
      'fixture-binding',
      'google',
      JSON.stringify(['google', malformed.linkedAt, null]),
      undefined,
    ),
  ).toEqual({ ok: false, code: 'LINK_STATE_CHANGED' });
  expect(api).toHaveBeenCalledTimes(1);
});
