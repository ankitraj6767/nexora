import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { muteKeyword, unmuteKeyword } from './safety-actions';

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

const addUnconfirmed = {
  ok: false,
  error: 'Could not confirm that the word was muted. Reload this page before trying again.',
};
const createdAt = '2026-12-09T02:31:00.123Z';
const muteCreated = { keyword: '#cafe', scope: 'FEED', createdAt };

it.each([
  ['＃Café', '#cafe'],
  ['\u001c#Café', '#cafe'],
  ['#Café! au lait', 'cafe au lait'],
  ['नमस्ते', 'नमस्ते'],
  [' ＨＥＬＬＯ_42 ', 'hello_42'],
])('confirms the canonical muted word %s and its selected scope', async (submitted, canonical) => {
  const view = { ...muteCreated, keyword: canonical };
  fetchMock.mockResolvedValueOnce(Response.json(view, { status: 201 }));
  expect(await muteKeyword(submitted, 'FEED')).toEqual({ ok: true, muted: view });
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).toHaveBeenCalledExactlyOnceWith(path);
});

it.each([
  () => Response.json(muteCreated),
  () => Response.json(muteCreated, { status: 201, headers: { 'Content-Range': 'bytes 0-99/200' } }),
  () =>
    new Response(JSON.stringify(muteCreated), {
      status: 201,
      headers: { 'Content-Type': 'text/plain' },
    }),
  () => Response.json({ ...muteCreated, keyword: '#different' }, { status: 201 }),
  () => Response.json({ ...muteCreated, scope: 'ALL' }, { status: 201 }),
  () => Response.json({ ...muteCreated, expiresAt: '2026-12-10T02:31:00.123Z' }, { status: 201 }),
  () => Response.json({ ...muteCreated, createdAt: 'invalid' }, { status: 201 }),
])('never confirms a mismatched or incomplete create receipt', async (receipt) => {
  fetchMock.mockResolvedValueOnce(receipt());
  expect(await muteKeyword('#Café', 'FEED')).toEqual(addUnconfirmed);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('requires the precise duration from the native creation time', async () => {
  fetchMock.mockResolvedValueOnce(
    Response.json({ ...muteCreated, expiresAt: '2026-12-10T02:31:00.123Z' }, { status: 201 }),
  );
  expect(await muteKeyword('#Café', 'FEED', 1)).toMatchObject({ ok: true });
  fetchMock.mockResolvedValueOnce(
    Response.json({ ...muteCreated, expiresAt: '2026-12-16T02:31:00.123Z' }, { status: 201 }),
  );
  expect(await muteKeyword('#Café', 'FEED', 1)).toEqual(addUnconfirmed);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(revalidatePath).toHaveBeenCalledOnce();
});

it('keeps native field validation and never resends a refused create', async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect(await muteKeyword('#Café', 'FEED')).toMatchObject({ ok: false });
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});
