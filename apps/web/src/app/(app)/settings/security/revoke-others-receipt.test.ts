import { beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { revokeOtherSessions } from './security-actions';

vi.mock('./sessions/session-scope', () => ({
  verifySessionSelection: vi.fn(() => Promise.resolve(true)),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/session', () => ({ clearSession: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const path = '/api/v1/auth/sessions/revoke-others';
beforeEach(() => vi.resetAllMocks());

it.each([0, 2, 2147483647])('returns only the confirmed server count %s', async (count) => {
  vi.mocked(api).mockImplementationOnce((_path, options) => {
    options?.onHeaders?.(new Headers({ 'content-type': 'application/json' }));
    return Promise.resolve({ sessionsEnded: count });
  });
  expect(await revokeOtherSessions('fixture-owner', 'fixture-binding')).toEqual({
    ok: true,
    sessionsEnded: count,
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(path, {
    method: 'POST',
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
    onHeaders: vi.mocked(api).mock.calls[0]?.[1]?.onHeaders,
  });
  expect(revalidatePath).toHaveBeenCalledExactlyOnceWith('/settings/security/sessions');
});

it.each([
  undefined,
  null,
  {},
  { sessionsEnded: -1 },
  { sessionsEnded: 1.5 },
  { sessionsEnded: '2' },
  { sessionsEnded: 2147483648 },
])('does not invent a count when the receipt is missing or invalid %#', async (value) => {
  vi.mocked(api).mockResolvedValueOnce(value);
  expect(await revokeOtherSessions('fixture-owner', 'fixture-binding')).toEqual({
    ok: false,
    error: 'Could not confirm sign-out. Reload the device list before trying again.',
    code: 'SESSION_REVOCATION_UNCONFIRMED',
  });
  expect(api).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it.each([
  new Error('Transport closed'),
  new ApiError(202, undefined, 'Unconfirmed'),
  new ApiError(500, undefined, 'Failed'),
])('leaves an uncertain write unconfirmed without replay %#', async (error) => {
  vi.mocked(api).mockRejectedValueOnce(error);
  expect(await revokeOtherSessions('fixture-owner', 'fixture-binding')).toEqual({
    ok: false,
    error: 'Could not confirm sign-out. Reload the device list before trying again.',
    code: 'SESSION_REVOCATION_UNCONFIRMED',
  });
  expect(api).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('keeps the authorization denial without trying another write', async () => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Not allowed.' } }, ''),
  );
  expect(await revokeOtherSessions('fixture-owner', 'fixture-binding')).toEqual({
    ok: false,
    error: 'Not allowed.',
    code: 'FORBIDDEN',
  });
  expect(api).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});
