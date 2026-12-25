import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { clearInteractionLimits, setInteractionLimits } from './safety-actions';
import { readSafetyLimits } from './safety-view';
import { verifyCurrentStepUpScope } from './security/step-up-actions';
vi.mock('./safety-view', async (original) => ({
  ...(await original<typeof import('./safety-view')>()),
  readSafetyLimits: vi.fn(),
}));
vi.mock('./security/step-up-actions', () => ({ verifyCurrentStepUpScope: vi.fn() }));
import type { InteractionSurface } from '@/lib/types';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/session', () => ({
  getAccessToken: vi.fn(() => Promise.resolve('synthetic-session')),
  getRefreshToken: vi.fn(() => Promise.resolve('must-not-refresh')),
  clearSession: vi.fn(),
  setSession: vi.fn(),
  toSessionTokens: vi.fn(),
}));

const fetchMock = vi.fn<typeof fetch>();
const failure = { ok: false, code: 'LIMITS_REVIEW' };
const off = { active: false, surfaces: [], nonFollowers: false, recentFollowers: false };
const selection = {
  durationDays: 3,
  surfaces: ['MESSAGES', 'COMMENTS'] as InteractionSurface[],
  nonFollowers: true,
  recentFollowers: false,
};
const view = {
  active: true,
  enabledAt: '2026-02-03T00:00:00Z',
  expiresAt: '2026-02-06T00:00:00Z',
  surfaces: ['COMMENTS', 'MESSAGES'] as InteractionSurface[],
  nonFollowers: true,
  recentFollowers: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(readSafetyLimits).mockReset().mockResolvedValueOnce(off).mockResolvedValue(view);
  vi.mocked(verifyCurrentStepUpScope).mockReset().mockResolvedValue({ ok: true });
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());
const set = () => setInteractionLimits('owner', 'binding', off, selection);
const clear = () => {
  vi.mocked(readSafetyLimits).mockReset().mockResolvedValueOnce(view).mockResolvedValue(off);
  return clearInteractionLimits('owner', 'binding', view);
};

it('confirms only the exact active policy and permits the server sorting surfaces', async () => {
  fetchMock.mockResolvedValueOnce(Response.json(view));
  expect(await set()).toEqual({ ok: true, limits: view });
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('/api/v1/users/me/interaction-limits'),
    expect.objectContaining({ method: 'PUT', redirect: 'error', cache: 'no-store' }),
  );
  expect(revalidatePath).not.toHaveBeenCalled();
});

it.each([
  { ...view, active: false },
  { ...view, surfaces: ['COMMENTS'] },
  { ...view, surfaces: ['COMMENTS', 'COMMENTS'] },
  { ...view, nonFollowers: false },
  { ...view, recentFollowers: true },
  { ...view, expiresAt: '2026-02-04T00:00:00Z' },
  { ...view, enabledAt: 'invalid' },
  null,
])('does not confirm missing or different settings', async (response) => {
  fetchMock.mockResolvedValueOnce(Response.json(response));
  expect(await set()).toEqual(failure);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

const incompletePutResponses: ResponseInit[] = [
  { status: 202 },
  { status: 206 },
  { status: 200, headers: { 'content-type': 'text/plain' } },
  { status: 200, headers: { 'content-range': 'bytes 0-30/55' } },
];

it.each(incompletePutResponses)(
  'does not confirm partial or unexpected PUT responses',
  async (init) => {
    fetchMock.mockResolvedValueOnce(Response.json(view, init));
    expect(await set()).toEqual(failure);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);

it('confirms removal on the controller’s exact no-content receipt', async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
  expect(await clear()).toEqual({ ok: true, limits: off });
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('/api/v1/users/me/interaction-limits'),
    expect.objectContaining({ method: 'DELETE', redirect: 'error', cache: 'no-store' }),
  );
  expect(revalidatePath).not.toHaveBeenCalled();
});

it.each([200, 202, 205, 206, 502])('does not confirm removal on status %s', async (status) => {
  fetchMock.mockResolvedValueOnce(new Response(status === 205 ? null : '{}', { status }));
  expect(await clear()).toEqual(failure);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it.each([clear, set])(
  'keeps a known denial without refreshing or repeating the mutation',
  async (change) => {
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { error: { code: 'UNAUTHORIZED', message: 'Sign in again.' } },
        { status: 401 },
      ),
    );
    expect(await change()).toEqual(failure);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);

it('does not treat a ranged no-content response as removal', async () => {
  fetchMock.mockResolvedValueOnce(
    new Response(null, { status: 204, headers: { 'content-range': 'bytes 0-30/55' } }),
  );
  expect(await clear()).toEqual(failure);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('refuses a changed policy before replacing the owner’s current safety limits', async () => {
  vi.mocked(readSafetyLimits).mockReset().mockResolvedValueOnce(view);
  expect(await set()).toEqual(failure);
  expect(fetchMock).not.toHaveBeenCalled();
});
it('refuses a stale owner before reads or writes', async () => {
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValueOnce({ ok: false });
  expect(await set()).toEqual(failure);
  expect(readSafetyLimits).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});
it('does not claim off when the 204 has no exact inactive own readback', async () => {
  vi.mocked(readSafetyLimits).mockReset().mockResolvedValueOnce(view).mockResolvedValueOnce(view);
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
  expect(await clearInteractionLimits('owner', 'binding', view)).toEqual(failure);
  expect(fetchMock).toHaveBeenCalledOnce();
});
it('does not remove a changed active policy', async () => {
  vi.mocked(readSafetyLimits)
    .mockReset()
    .mockResolvedValueOnce({ ...view, recentFollowers: true });
  expect(await clearInteractionLimits('owner', 'binding', view)).toEqual(failure);
  expect(fetchMock).not.toHaveBeenCalled();
});
it('confirms only the durable exact active policy, rejecting a distinct timestamp within a millisecond', async () => {
  const original = {
    ...view,
    enabledAt: '2026-02-03T00:00:00.123456Z',
    expiresAt: '2026-02-06T00:00:00.123456Z',
  };
  vi.mocked(readSafetyLimits)
    .mockReset()
    .mockResolvedValueOnce(off)
    .mockResolvedValueOnce({
      ...original,
      enabledAt: '2026-02-03T00:00:00.123457Z',
      expiresAt: '2026-02-06T00:00:00.123457Z',
    });
  fetchMock.mockResolvedValueOnce(Response.json(original));
  expect(await set()).toEqual(failure);
});
