import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { muteKeyword, unmuteKeyword } from './safety-actions';
import { readMutedKeywords } from './safety-view';
import { verifyCurrentStepUpScope } from './security/step-up-actions';
import type { MutedKeywordView, MuteScope } from '@/lib/types';
vi.mock('./safety-view', async (original) => ({
  ...(await original<typeof import('./safety-view')>()),
  readMutedKeywords: vi.fn(),
}));
vi.mock('./security/step-up-actions', () => ({ verifyCurrentStepUpScope: vi.fn() }));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/session', () => ({
  getAccessToken: vi.fn(() => Promise.resolve('synthetic-session')),
  getRefreshToken: vi.fn(() => Promise.resolve('must-not-refresh')),
  clearSession: vi.fn(),
  setSession: vi.fn(),
  toSessionTokens: vi.fn(),
}));

const fetchMock = vi.fn<typeof fetch>();
const word = 'test phrase';
const expected: MutedKeywordView = {
  keyword: word,
  scope: 'ALL',
  createdAt: '2026-12-09T02:31:00.123Z',
};
const failure = { ok: false, code: 'MUTE_REVIEW' };
const remove = () => {
  vi.mocked(readMutedKeywords).mockReset().mockResolvedValueOnce([expected]).mockResolvedValue([]);
  return unmuteKeyword('owner', 'binding', expected);
};
const add = (keyword: string, scope: MuteScope, days?: number, receipt?: MutedKeywordView) => {
  vi.mocked(readMutedKeywords)
    .mockReset()
    .mockResolvedValueOnce([])
    .mockResolvedValue(receipt ? [receipt] : []);
  return muteKeyword('owner', 'binding', [], keyword, scope, days);
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(verifyCurrentStepUpScope).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(readMutedKeywords).mockReset();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

it('only confirms the exact no-content response for the submitted word', async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
  expect(await remove()).toEqual({ ok: true, keywords: [] });
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('/api/v1/graph/muted-keywords?keyword=test%20phrase'),
    expect.objectContaining({ method: 'DELETE', redirect: 'error', cache: 'no-store' }),
  );
  expect(revalidatePath).not.toHaveBeenCalled();
});

it.each([200, 202, 205, 206, 429, 502])('does not report removal on status %s', async (status) => {
  fetchMock.mockResolvedValue(new Response(status === 205 ? null : '{}', { status }));
  const result = await remove();
  expect(result.ok).toBe(false);
  if (status !== 429) expect(result).toEqual(failure);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('does not report removal on a ranged 204', async () => {
  fetchMock.mockResolvedValueOnce(
    new Response(null, { status: 204, headers: { 'content-range': 'bytes 0-1/3' } }),
  );
  expect(await remove()).toEqual(failure);
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('does not retry a lost response', async () => {
  fetchMock.mockRejectedValue(new TypeError('interrupted'));
  expect(await remove()).toEqual(failure);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('keeps a known permission refusal without repeating the action', async () => {
  fetchMock.mockResolvedValue(
    Response.json({ error: { code: 'FORBIDDEN', message: 'Not allowed.' } }, { status: 403 }),
  );
  expect(await remove()).toEqual(failure);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

const addUnconfirmed = failure;
const createdAt = '2026-12-09T02:31:00.123Z';
const muteCreated: MutedKeywordView = { keyword: '#cafe', scope: 'FEED', createdAt };

it.each([
  ['＃Café', '#cafe'],
  ['\u001c#Café', '#cafe'],
  ['#Café! au lait', 'cafe au lait'],
  ['नमस्ते', 'नमस्ते'],
  [' ＨＥＬＬＯ_42 ', 'hello_42'],
])('confirms the canonical muted word %s and its selected scope', async (submitted, canonical) => {
  const view = { ...muteCreated, keyword: canonical };
  fetchMock.mockResolvedValueOnce(Response.json(view, { status: 201 }));
  expect(await add(submitted, 'FEED', undefined, view)).toEqual({
    ok: true,
    muted: view,
    keywords: [view],
  });
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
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
  expect(await add('#Café', 'FEED')).toEqual(addUnconfirmed);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('requires the precise duration from the native creation time', async () => {
  fetchMock.mockResolvedValueOnce(
    Response.json({ ...muteCreated, expiresAt: '2026-12-10T02:31:00.123Z' }, { status: 201 }),
  );
  expect(
    await add('#Café', 'FEED', 1, { ...muteCreated, expiresAt: '2026-12-10T02:31:00.123Z' }),
  ).toMatchObject({ ok: true });
  fetchMock.mockResolvedValueOnce(
    Response.json({ ...muteCreated, expiresAt: '2026-12-16T02:31:00.123Z' }, { status: 201 }),
  );
  expect(await add('#Café', 'FEED', 1)).toEqual(addUnconfirmed);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('keeps native field validation and never resends a refused create', async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect(await add('#Café', 'FEED')).toMatchObject({ ok: false });
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('refuses a stale owner before reading or removing a word', async () => {
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValueOnce({ ok: false });
  expect(await remove()).toEqual(failure);
  expect(readMutedKeywords).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});
it('refuses to overwrite a word changed elsewhere since it was rendered', async () => {
  vi.mocked(readMutedKeywords).mockResolvedValueOnce([{ ...expected, scope: 'FEED' }]);
  expect(await muteKeyword('owner', 'binding', [expected], word, 'ALL')).toEqual(failure);
  expect(fetchMock).not.toHaveBeenCalled();
});
it('does not infer removal from exact 204 if own word still exists', async () => {
  vi.mocked(readMutedKeywords).mockResolvedValueOnce([expected]).mockResolvedValueOnce([expected]);
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
  expect(await unmuteKeyword('owner', 'binding', expected)).toEqual(failure);
  expect(fetchMock).toHaveBeenCalledOnce();
});
it('does not confirm a native create if the durable row is missing or changed', async () => {
  fetchMock.mockResolvedValueOnce(Response.json(muteCreated, { status: 201 }));
  expect(await add('#Café', 'FEED', undefined, { ...muteCreated, scope: 'ALL' })).toEqual(failure);
  expect(fetchMock).toHaveBeenCalledOnce();
});
it('does not silently convert malformed timed scope to an indefinite mute', async () => {
  expect(await muteKeyword('owner', 'binding', [], word, 'ALL', NaN)).toMatchObject({
    ok: false,
    code: 'OUT_OF_RANGE',
  });
  expect(fetchMock).not.toHaveBeenCalled();
});
