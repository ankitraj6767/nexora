import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import { POST } from './route';
const origin = 'https://synthetic.example';
function request(
  body: string,
  overrides: Record<string, string | null> = {},
  target = origin + '/api/device-preferences',
) {
  const headers = new Headers({
    Origin: origin,
    Host: new URL(origin).host,
    'Sec-Fetch-Site': 'same-origin',
    'Content-Type': 'application/json',
  });
  for (const [key, value] of Object.entries(overrides)) {
    if (value === null) headers.delete(key);
    else headers.set(key, value);
  }
  return new NextRequest(target, { method: 'POST', headers, body });
}
afterEach(() => vi.unstubAllEnvs());
it.each([
  ['theme', 'dark', 'nx_theme'],
  ['dataSaver', 'on', 'nx_data_saver'],
  ['dataSaver', 'off', 'nx_data_saver'],
])(
  'acknowledges only one device preference %s/%s with native root cookie and empty204',
  async (key, value, cookie) => {
    vi.stubEnv('NEXORA_COOKIE_SECURE', 'true');
    const response = await POST(request(JSON.stringify({ key, value })));
    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.getSetCookie()).toHaveLength(1);
    const stored = response.headers.get('set-cookie') ?? '';
    expect(stored).toMatch(new RegExp('^' + cookie + '=' + value + ';'));
    expect(stored).toMatch(/Path=\//);
    expect(stored).toMatch(/Max-Age=34560000/);
    expect(stored).toMatch(/SameSite=lax/i);
    expect(stored).toMatch(/Secure/);
    expect(stored).not.toMatch(/HttpOnly|nx_at|nx_rt/);
  },
);
it.each([
  ['theme', 'nx_theme'],
  ['dataSaver', 'nx_data_saver'],
])('deletes exactly the selected cookie when following system', async (key, cookie) => {
  const response = await POST(request(JSON.stringify({ key, value: 'system' })));
  expect(response.status).toBe(204);
  expect(response.headers.getSetCookie()).toHaveLength(1);
  expect(response.headers.get('set-cookie')).toMatch(new RegExp('^' + cookie + '=; .*Path=/'));
  expect(response.headers.get('set-cookie')).toMatch(/Expires=Thu, 01 Jan 1970/);
});
it('rejects untrusted requests, unknown and cross-feature keys, oversized or malformed fields without writing any cookie', async () => {
  vi.stubEnv('NEXORA_COOKIE_SECURE', 'true');
  const body = '{"key":"theme","value":"dark"}';
  const rows = await Promise.all([
    POST(request(body, { Origin: 'https://other.example' })),
    POST(request(body, { Origin: null })),
    POST(request(body, { 'Sec-Fetch-Site': 'same-site' })),
    POST(request(body, { 'Content-Type': 'text/plain' })),
    POST(request('{"key":"motion","value":"reduce"}')),
    POST(request('{"key":"theme","value":"on"}')),
    POST(request('{"key":"dataSaver","value":"dark"}')),
    POST(request('{"key":"theme","value":"dark","more":1}')),
    POST(request(body.padEnd(129))),
    POST(request('{')),
  ]);
  expect(rows.map((r) => r.status)).toEqual([403, 403, 403, 415, 400, 400, 400, 400, 400, 400]);
  expect(rows.every((r) => !r.headers.has('set-cookie'))).toBe(true);
});
it('permits only the same actual loopback Host in insecure isolated development', async () => {
  vi.stubEnv('NEXORA_COOKIE_SECURE', 'false');
  const body = '{"key":"theme","value":"dark"}';
  const response = await POST(
    request(
      body,
      { Origin: 'http://127.0.0.1:13100', Host: '127.0.0.1:13100' },
      'http://127.0.0.1:13100/api/device-preferences',
    ),
  );
  expect(response.status).toBe(204);
  expect(response.headers.get('set-cookie')).not.toMatch(/Secure/);
});
