import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { rememberLocale } from '../../locale-actions';
import { saveLocalePreferences } from './preferences-actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('../../locale-actions', () => ({ rememberLocale: vi.fn() }));
vi.mock('@/lib/session', () => ({
  getAccessToken: vi.fn(() => Promise.resolve('synthetic-session')),
  getRefreshToken: vi.fn(() => Promise.resolve('must-not-refresh')),
  clearSession: vi.fn(),
  setSession: vi.fn(),
  toSessionTokens: vi.fn(),
  cookieSecure: vi.fn(),
}));

const http = vi.fn<typeof fetch>();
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
const unconfirmed = {
  ok: false,
  error: 'We could not confirm your language and region changes. Reload to check what was saved.',
};

beforeEach(() => {
  vi.clearAllMocks();
  http.mockReset();
  vi.stubGlobal('fetch', http);
});
afterEach(() => vi.unstubAllGlobals());

it('acknowledges the exact normalized preferences and only then mirrors the locale', async () => {
  http.mockResolvedValueOnce(Response.json(stored));
  expect(await saveLocalePreferences(changes)).toEqual({ ok: true, view: stored });
  expect(http).toHaveBeenCalledTimes(1);
  expect(http).toHaveBeenCalledWith(
    expect.stringContaining('/api/v1/users/me/preferences'),
    expect.objectContaining({
      method: 'PATCH',
      body: JSON.stringify(changes),
    }),
  );
  expect(rememberLocale).toHaveBeenCalledWith(stored.locale);
  expect(revalidatePath).toHaveBeenCalledWith('/', 'layout');
});

it.each([
  { ...stored, locale: 'en-IN' },
  { ...stored, timezone: 'Asia/Tokyo' },
  { ...stored, contentLanguages: ['en', 'hi'] },
  { ...stored, translateAutomatically: true },
  { ...stored, translateAutomatically: undefined },
])('does not mark a stale or incomplete response saved (%j)', async (receipt) => {
  http.mockResolvedValueOnce(Response.json(receipt));
  expect(await saveLocalePreferences(changes)).toEqual(unconfirmed);
  expect(http).toHaveBeenCalledTimes(1);
  expect(rememberLocale).not.toHaveBeenCalled();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it.each([
  () => new Response(null, { status: 204 }),
  () => Response.json(stored, { status: 206 }),
  () => Response.json(stored, { headers: { 'Content-Range': 'bytes 0-99/200' } }),
  () => new Response(JSON.stringify(stored), { headers: { 'Content-Type': 'text/plain' } }),
  () => new Response('{', { headers: { 'Content-Type': 'application/json' } }),
])('does not use an incomplete or wrong-media transport receipt', async (receipt) => {
  http.mockResolvedValueOnce(receipt());
  expect(await saveLocalePreferences(changes)).toEqual(unconfirmed);
  expect(http).toHaveBeenCalledTimes(1);
  expect(rememberLocale).not.toHaveBeenCalled();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('accepts an explicitly cleared reading-language list without changing other fields', async () => {
  const view = { ...stored, contentLanguages: [] };
  http.mockResolvedValueOnce(Response.json(view));
  expect(await saveLocalePreferences({ contentLanguages: [] })).toEqual({ ok: true, view });
  expect(http).toHaveBeenCalledTimes(1);
});

it('does not send an empty update', async () => {
  expect(await saveLocalePreferences({})).toEqual({ ok: true });
  expect(http).not.toHaveBeenCalled();
});
