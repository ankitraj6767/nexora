import { afterEach, expect, it, vi } from 'vitest';
import { confirmedDeviceCookie, saveDevicePreference } from './device-preference-client';
afterEach(() => vi.unstubAllGlobals());
it('confirms only the named device cookie, with absence for fallback and no inference from duplicates', () => {
  expect(confirmedDeviceCookie('theme', 'dark', 'nx_theme=dark; nx_data_saver=off')).toBe(true);
  expect(confirmedDeviceCookie('theme', 'dark', 'nx_theme=light')).toBe(false);
  expect(confirmedDeviceCookie('theme', 'dark', 'nx_theme=dark; nx_theme=dark')).toBe(false);
  expect(confirmedDeviceCookie('theme', 'system', 'nx_data_saver=off')).toBe(true);
  expect(confirmedDeviceCookie('theme', 'system', 'nx_theme=')).toBe(false);
  expect(confirmedDeviceCookie('dataSaver', 'on', 'nx_theme=light; nx_data_saver=on')).toBe(true);
});
it('requires exact native204 plus browser cookie readback and never repeats uncertain write', async () => {
  const request = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('document', { cookie: 'nx_theme=dark' });
  expect(await saveDevicePreference('theme', 'dark')).toBe(true);
  expect(request).toHaveBeenCalledExactlyOnceWith(
    '/api/device-preferences',
    expect.objectContaining({
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'theme', value: 'dark' }),
    }),
  );
  vi.stubGlobal('document', { cookie: 'nx_theme=light' });
  expect(await saveDevicePreference('theme', 'dark')).toBe(false);
  request.mockResolvedValueOnce(new Response(null, { status: 200 }));
  expect(await saveDevicePreference('theme', 'light')).toBe(false);
  request.mockRejectedValueOnce(new Error('synthetic timeout'));
  expect(await saveDevicePreference('theme', 'light')).toBe(false);
  expect(request).toHaveBeenCalledTimes(4);
});
