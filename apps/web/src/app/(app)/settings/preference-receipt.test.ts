import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { rememberLocale } from '../../locale-actions';
import {
  saveLocalePreferences,
  mirrorOwnedLocale,
  readOwnedLocalePreferences,
} from './preferences-actions';
import { verifyCurrentStepUpScope } from './security/step-up-actions';
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('../../locale-actions', () => ({ rememberLocale: vi.fn() }));
vi.mock('./security/step-up-actions', () => ({ verifyCurrentStepUpScope: vi.fn() }));
vi.mock('@/lib/session', () => ({
  getAccessToken: vi.fn(() => Promise.resolve('synthetic-session')),
  getRefreshToken: vi.fn(() => Promise.resolve('must-not-refresh')),
  clearSession: vi.fn(),
  setSession: vi.fn(),
  toSessionTokens: vi.fn(),
  cookieSecure: vi.fn(),
}));
const http = vi.fn<typeof fetch>();
const before = {
  locale: 'en-IN',
  timezone: 'UTC',
  region: 'IN',
  countryCode: 'IN',
  contentLanguages: ['en'],
  translateAutomatically: true,
};
const stored = {
  locale: 'hi-IN',
  timezone: 'Asia/Kolkata',
  region: 'IN',
  countryCode: 'IN',
  contentLanguages: ['hi', 'en'],
  translateAutomatically: false,
};
const changes = {
  locale: 'hi-in',
  timezone: 'Asia/Kolkata',
  contentLanguages: ['hi-IN', 'en', 'hi'],
  translateAutomatically: false,
};
const review = { ok: false, code: 'LANGUAGE_REVIEW' };
const save = () => saveLocalePreferences('owner', 'binding', before, changes);
beforeEach(() => {
  vi.clearAllMocks();
  http.mockReset();
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValue({ ok: true });
  vi.stubGlobal('fetch', http);
});
afterEach(() => vi.unstubAllGlobals());
it('confirms exactly normalized native receipt and current durable readback, without cookie or Flight mutation', async () => {
  http
    .mockResolvedValueOnce(Response.json(before))
    .mockResolvedValueOnce(Response.json(stored))
    .mockResolvedValueOnce(Response.json(stored));
  expect(await save()).toEqual({ ok: true, view: stored });
  expect(http).toHaveBeenNthCalledWith(
    2,
    expect.stringContaining('/api/v1/users/me/preferences'),
    expect.objectContaining({ method: 'PATCH', body: JSON.stringify(changes), redirect: 'error' }),
  );
  expect(http).toHaveBeenCalledTimes(3);
  expect(rememberLocale).not.toHaveBeenCalled();
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('mirrors a device locale only on an exact current own read, with no preference PATCH', async () => {
  http.mockResolvedValueOnce(Response.json(stored));
  expect(await mirrorOwnedLocale('owner', 'binding', stored.locale)).toEqual({ ok: true });
  expect(rememberLocale).toHaveBeenCalledExactlyOnceWith(stored.locale);
  expect(http).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('/api/v1/users/me/preferences'),
    expect.objectContaining({ method: 'GET' }),
  );
});
it('refuses a stale owner before any preference or mirror request', async () => {
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValue({ ok: false });
  expect(await save()).toEqual(review);
  expect(await mirrorOwnedLocale('owner', 'binding', stored.locale)).toEqual(review);
  expect(http).not.toHaveBeenCalled();
  expect(rememberLocale).not.toHaveBeenCalled();
});
it('will not overwrite the same field changed elsewhere from its rendered baseline', async () => {
  http.mockResolvedValueOnce(Response.json({ ...before, timezone: 'Europe/Berlin' }));
  expect(await save()).toEqual(review);
  expect(http).toHaveBeenCalledOnce();
});
it.each([
  { ...stored, locale: 'en-IN' },
  { ...stored, timezone: 'Asia/Tokyo' },
  { ...stored, contentLanguages: ['en', 'hi'] },
  { ...stored, translateAutomatically: true },
  { ...stored, translateAutomatically: undefined },
])('refuses incomplete or stale native write receipt', async (receipt) => {
  http.mockResolvedValueOnce(Response.json(before)).mockResolvedValueOnce(Response.json(receipt));
  expect(await save()).toEqual(review);
  expect(http).toHaveBeenCalledTimes(2);
  expect(rememberLocale).not.toHaveBeenCalled();
});
it.each([
  () => new Response(null, { status: 204 }),
  () => Response.json(stored, { status: 206 }),
  () => Response.json(stored, { headers: { 'Content-Range': 'bytes 0-99/200' } }),
  () => new Response(JSON.stringify(stored), { headers: { 'Content-Type': 'text/plain' } }),
  () => new Response('{', { headers: { 'Content-Type': 'application/json' } }),
])('does not use an incomplete or wrong-media transport write', async (receipt) => {
  http.mockResolvedValueOnce(Response.json(before)).mockResolvedValueOnce(receipt());
  expect(await save()).toEqual(review);
  expect(http).toHaveBeenCalledTimes(2);
});
it('requires durable readback after a matching write receipt', async () => {
  http
    .mockResolvedValueOnce(Response.json(before))
    .mockResolvedValueOnce(Response.json(stored))
    .mockResolvedValueOnce(Response.json({ ...stored, timezone: 'UTC' }));
  expect(await save()).toEqual(review);
  expect(http).toHaveBeenCalledTimes(3);
});
it('clears only the explicit reading list and learns the unchanged other fields', async () => {
  const fresh = { ...before, timezone: 'Europe/Berlin' };
  const view = { ...fresh, contentLanguages: [] };
  http
    .mockResolvedValueOnce(Response.json(fresh))
    .mockResolvedValueOnce(Response.json(view))
    .mockResolvedValueOnce(Response.json(view));
  expect(await saveLocalePreferences('owner', 'binding', before, { contentLanguages: [] })).toEqual(
    { ok: true, view },
  );
  expect(http).toHaveBeenNthCalledWith(
    2,
    expect.any(String),
    expect.objectContaining({ body: JSON.stringify({ contentLanguages: [] }) }),
  );
});
it('does not send an empty update, but still checks the current own preferences', async () => {
  http.mockResolvedValueOnce(Response.json(before));
  expect(await saveLocalePreferences('owner', 'binding', before, {})).toEqual({
    ok: true,
    view: before,
  });
  expect(http).toHaveBeenCalledOnce();
});
it('rejects an incomplete catalogue rather than letting absent content or translation be overwritten', async () => {
  http.mockResolvedValueOnce(Response.json({ ...before, contentLanguages: undefined }));
  expect(await readOwnedLocalePreferences('owner', 'binding')).toBeNull();
});
it('cannot mirror a different or stale exact native locale', async () => {
  http.mockResolvedValueOnce(Response.json(before));
  expect(await mirrorOwnedLocale('owner', 'binding', stored.locale)).toEqual(review);
  expect(rememberLocale).not.toHaveBeenCalled();
});
