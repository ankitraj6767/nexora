import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { unmuteKeyword } from './safety-actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/session', () => ({
  getAccessToken: vi.fn(() => Promise.resolve('synthetic-session')),
  getRefreshToken: vi.fn(() => Promise.resolve('must-not-refresh')),
  clearSession: vi.fn(),
  setSession: vi.fn(),
  toSessionTokens: vi.fn(),
}));

const fetchMock = vi.fn<typeof fetch>();
const path = '/settings/muted-words';
const word = '#test phrase';
const failure = {
  ok: false,
  error: 'Could not confirm that the word was unmuted. Reload this page before trying again.',
};

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

it('only confirms the exact no-content response for the submitted word', async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
  expect(await unmuteKeyword(word)).toEqual({ ok: true });
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('/api/v1/graph/muted-keywords?keyword=%23test%20phrase'),
    expect.objectContaining({ method: 'DELETE', redirect: 'error', cache: 'no-store' }),
  );
  expect(revalidatePath).toHaveBeenCalledExactlyOnceWith(path);
});

it.each([200, 202, 205, 206, 429, 502])('does not report removal on status %s', async (status) => {
  fetchMock.mockResolvedValue(new Response(status === 205 ? null : '{}', { status }));
  const result = await unmuteKeyword(word);
  expect(result.ok).toBe(false);
  if (status !== 429) expect(result).toEqual(failure);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('does not report removal on a ranged 204', async () => {
  fetchMock.mockResolvedValueOnce(
    new Response(null, { status: 204, headers: { 'content-range': 'bytes 0-1/3' } }),
  );
  expect(await unmuteKeyword(word)).toEqual(failure);
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('does not retry a lost response', async () => {
  fetchMock.mockRejectedValue(new TypeError('interrupted'));
  expect(await unmuteKeyword(word)).toEqual(failure);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('keeps a known permission refusal without repeating the action', async () => {
  fetchMock.mockResolvedValue(
    Response.json({ error: { code: 'FORBIDDEN', message: 'Not allowed.' } }, { status: 403 }),
  );
  expect(await unmuteKeyword(word)).toEqual({
    ok: false,
    code: 'FORBIDDEN',
    error: 'Not allowed.',
  });
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});
