import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accessibilityAttributes, readAccessibility } from '@/lib/accessibility';
import { POST } from './route';

const origin = 'https://synthetic.example';

function request(
  body: string,
  overrides: Record<string, string | null> = {},
  serverUrl = origin + '/api/accessibility',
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
  return new NextRequest(serverUrl, { method: 'POST', headers, body });
}

afterEach(() => vi.unstubAllEnvs());

describe('device accessibility POST', () => {
  it('acknowledges each independent key without touching other preferences; SSR consumes the same cookies', async () => {
    vi.stubEnv('NEXORA_COOKIE_SECURE', 'true');
    const choices = [
      ['motion', 'reduce', 'nx_motion'],
      ['textSize', 'larger', 'nx_text'],
      ['contrast', 'more', 'nx_contrast'],
    ] as const;
    const responses = await Promise.all(
      choices.map(([key, value]) => POST(request(JSON.stringify({ key, value })))),
    );
    const stored = new Map<string, string>();
    for (const [index, response] of responses.entries()) {
      const [, value, name] = choices[index]!;
      expect(response.status).toBe(204);
      expect(await response.text()).toBe('');
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      const cookie = response.headers.get('set-cookie')!;
      expect(cookie).toMatch(new RegExp('^' + name + '=' + value + ';'));
      expect(cookie).toMatch(/Path=\//);
      expect(cookie).toMatch(/Max-Age=34560000/);
      expect(cookie).toMatch(/SameSite=lax/i);
      expect(cookie).toMatch(/Secure/);
      expect(cookie).not.toMatch(/HttpOnly|nx_at|nx_rt/);
      expect(response.headers.getSetCookie()).toHaveLength(1);
      stored.set(name, value);
    }
    expect(accessibilityAttributes(readAccessibility((name) => stored.get(name)))).toEqual({
      'data-motion': 'reduce',
      'data-text-size': 'larger',
      'data-contrast': 'more',
    });
  });

  it('removes the chosen cookie at the default and preserves the system fallback', async () => {
    const response = await POST(request('{"key":"contrast","value":"system"}'));
    expect(response.status).toBe(204);
    expect(response.headers.get('set-cookie')).toMatch(/^nx_contrast=; .*Path=\//);
    expect(response.headers.get('set-cookie')).toMatch(/Expires=Thu, 01 Jan 1970/);
    expect(accessibilityAttributes(readAccessibility(() => undefined))).toEqual({});
  });

  it('accepts the actual standalone loopback Host even when NextURL normalizes it', async () => {
    vi.stubEnv('NEXORA_COOKIE_SECURE', 'false');
    const loopback = request(
      '{"key":"textSize","value":"larger"}',
      { Origin: 'http://127.0.0.1:13100', Host: '127.0.0.1:13100' },
      'http://127.0.0.1:13100/api/accessibility',
    );
    expect(loopback.nextUrl.origin).toBe('http://localhost:13100');
    const response = await POST(loopback);
    expect(response.status).toBe(204);
    expect(response.headers.get('set-cookie')).toMatch(/^nx_text=larger;/);
    expect(response.headers.get('set-cookie')).not.toMatch(/Secure/);
  });

  it('accepts HTTPS ingress that preserves public Host, not alternate forwarded origins', async () => {
    vi.stubEnv('NEXORA_COOKIE_SECURE', 'true');
    const body = '{"key":"motion","value":"reduce"}';
    const internal = 'http://internal-web:3000/api/accessibility';
    const accepted = await POST(request(body, { Host: 'synthetic.example:443' }, internal));
    expect(accepted.status).toBe(204);
    expect(accepted.headers.get('set-cookie')).toMatch(/Secure/);
    const denied = await Promise.all([
      POST(
        request(
          body,
          { Origin: 'https://alternate.example', 'X-Forwarded-Host': 'alternate.example' },
          internal,
        ),
      ),
      POST(
        request(
          body,
          { Host: 'internal-web:3000', 'X-Forwarded-Host': 'synthetic.example' },
          internal,
        ),
      ),
      POST(
        request(
          body,
          { Origin: 'http://synthetic.example', 'X-Forwarded-Proto': 'http' },
          internal,
        ),
      ),
      POST(request(body, { Host: 'synthetic.example, alternate.example' }, internal)),
    ]);
    expect(
      denied.every((response) => response.status === 403 && !response.headers.has('set-cookie')),
    ).toBe(true);
  });

  it('cannot acknowledge an untrusted origin, unsupported media type or malformed preference', async () => {
    const body = '{"key":"motion","value":"reduce"}';
    const results = await Promise.all([
      POST(request(body, { Origin: 'https://other.example' })),
      POST(request(body, { Origin: null })),
      POST(request(body, { Host: null })),
      POST(request(body, { 'Sec-Fetch-Site': 'same-site' })),
      POST(request(body, { 'Content-Type': 'text/plain' })),
      POST(request('{"key":"textSize","value":"more"}')),
      POST(request('{"key":"lang","value":"hi"}')),
      POST(request('{"key":"motion","value":"reduce","extra":true}')),
      POST(request(body.padEnd(129))),
      POST(request('{')),
    ]);
    expect(results.map((result) => result.status)).toEqual([
      403, 403, 403, 403, 415, 400, 400, 400, 400, 400,
    ]);
    expect(results.every((result) => !result.headers.has('set-cookie'))).toBe(true);
  });
});
