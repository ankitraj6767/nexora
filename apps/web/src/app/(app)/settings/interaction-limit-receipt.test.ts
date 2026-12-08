import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { clearInteractionLimits, setInteractionLimits } from './safety-actions';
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
const path = '/settings/interaction-limits';
const failure = {
  ok: false,
  error: 'Could not confirm your interaction limits. Reload this page before trying again.',
};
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
  surfaces: ['COMMENTS', 'MESSAGES'],
  nonFollowers: true,
  recentFollowers: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

it('confirms only the exact active policy and permits the server sorting surfaces', async () => {
  fetchMock.mockResolvedValueOnce(Response.json(view));
  expect(await setInteractionLimits(selection)).toEqual({ ok: true, limits: view });
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('/api/v1/users/me/interaction-limits'),
    expect.objectContaining({ method: 'PUT', redirect: 'error', cache: 'no-store' }),
  );
  expect(revalidatePath).toHaveBeenCalledExactlyOnceWith(path);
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
  expect(await setInteractionLimits(selection)).toEqual(failure);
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
    expect(await setInteractionLimits(selection)).toEqual(failure);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);

it('confirms removal on the controller’s exact no-content receipt', async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
  expect(await clearInteractionLimits()).toEqual({ ok: true });
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('/api/v1/users/me/interaction-limits'),
    expect.objectContaining({ method: 'DELETE', redirect: 'error', cache: 'no-store' }),
  );
  expect(revalidatePath).toHaveBeenCalledExactlyOnceWith(path);
});

it.each([200, 202, 205, 206, 502])('does not confirm removal on status %s', async (status) => {
  fetchMock.mockResolvedValueOnce(new Response(status === 205 ? null : '{}', { status }));
  expect(await clearInteractionLimits()).toEqual(failure);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it.each([clearInteractionLimits, () => setInteractionLimits(selection)])(
  'keeps a known denial without refreshing or repeating the mutation',
  async (change) => {
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { error: { code: 'UNAUTHORIZED', message: 'Sign in again.' } },
        { status: 401 },
      ),
    );
    expect(await change()).toEqual({ ok: false, error: 'Sign in again.', code: 'UNAUTHORIZED' });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);

it('does not treat a ranged no-content response as removal', async () => {
  fetchMock.mockResolvedValueOnce(
    new Response(null, { status: 204, headers: { 'content-range': 'bytes 0-30/55' } }),
  );
  expect(await clearInteractionLimits()).toEqual(failure);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});
