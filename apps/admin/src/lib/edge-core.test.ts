import { afterEach, describe, expect, it, vi } from 'vitest';
import { clientAddress, edgeHeadersFrom, validDeviceId } from './edge-core';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('clientAddress', () => {
  it('reads one hop from the right of X-Forwarded-For by default', () => {
    const headers = new Headers({ 'x-forwarded-for': '203.0.113.9, 198.51.100.1' });
    expect(clientAddress(headers)).toBe('198.51.100.1');
  });
  it('honours NEXORA_CLIENT_IP_HOPS, so client-written entries on the left are skipped', () => {
    vi.stubEnv('NEXORA_CLIENT_IP_HOPS', '2');
    const headers = new Headers({ 'x-forwarded-for': '6.6.6.6, 203.0.113.9, 198.51.100.1' });
    expect(clientAddress(headers)).toBe('203.0.113.9');
  });
  it('falls back to the leftmost entry when the chain is shorter than the hop count', () => {
    vi.stubEnv('NEXORA_CLIENT_IP_HOPS', '5');
    expect(clientAddress(new Headers({ 'x-forwarded-for': '203.0.113.9, 198.51.100.1' }))).toBe(
      '203.0.113.9',
    );
  });
  it('treats a zero or unparseable hop count as one', () => {
    const headers = new Headers({ 'x-forwarded-for': '203.0.113.9, 198.51.100.1' });
    for (const hops of ['0', 'abc', '-3']) {
      vi.stubEnv('NEXORA_CLIENT_IP_HOPS', hops);
      expect(clientAddress(headers), hops).toBe('198.51.100.1');
    }
  });
  it('uses x-real-ip only when there is no usable forwarded chain', () => {
    expect(clientAddress(new Headers({ 'x-real-ip': ' 192.0.2.4 ' }))).toBe('192.0.2.4');
    expect(clientAddress(new Headers({ 'x-forwarded-for': ' , ', 'x-real-ip': '192.0.2.4' }))).toBe(
      '192.0.2.4',
    );
    expect(
      clientAddress(new Headers({ 'x-forwarded-for': '198.51.100.1', 'x-real-ip': '192.0.2.4' })),
    ).toBe('198.51.100.1');
  });
  it('is undefined when neither header is present', () => {
    expect(clientAddress(new Headers())).toBeUndefined();
  });
});

describe('validDeviceId', () => {
  it('accepts 8 to 128 characters of the safe alphabet', () => {
    expect(validDeviceId('abcd1234')).toBe('abcd1234');
    expect(validDeviceId('A_b.c:d-9')).toBe('A_b.c:d-9');
    expect(validDeviceId('a'.repeat(128))).toBe('a'.repeat(128));
  });
  it('drops anything the API would drop', () => {
    for (const value of ['abc1234', 'a'.repeat(129), 'abcd 1234', 'abcd/1234', 'abcd1234\n', '']) {
      expect(validDeviceId(value), value).toBeUndefined();
    }
    expect(validDeviceId(undefined)).toBeUndefined();
  });
});

describe('edgeHeadersFrom', () => {
  const incoming = new Headers({
    'x-forwarded-for': '198.51.100.1',
    'user-agent': 'Browser/1.0',
  });

  it('sends only the device id when no secret is configured outside development', () => {
    vi.stubEnv('NEXORA_EDGE_BFF_SHARED_SECRET', '');
    vi.stubEnv('NODE_ENV', 'production');
    expect(edgeHeadersFrom(incoming, 'device-0001')).toEqual({
      'X-Nexora-Device-Id': 'device-0001',
    });
    expect(edgeHeadersFrom(incoming, 'bad id')).toEqual({});
  });
  it('asserts the address and user agent alongside the configured secret', () => {
    vi.stubEnv('NEXORA_EDGE_BFF_SHARED_SECRET', 'configured-secret');
    expect(edgeHeadersFrom(incoming, 'device-0001')).toEqual({
      'X-Nexora-Device-Id': 'device-0001',
      'X-Nexora-Edge-Secret': 'configured-secret',
      'X-Nexora-Client-Ip': '198.51.100.1',
      'X-Nexora-Client-User-Agent': 'Browser/1.0',
    });
  });
  it('uses the local-only secret on a development server with none configured', () => {
    vi.stubEnv('NEXORA_EDGE_BFF_SHARED_SECRET', '');
    vi.stubEnv('NODE_ENV', 'development');
    expect(edgeHeadersFrom(incoming, undefined)['X-Nexora-Edge-Secret']).toBe(
      'nexora_edge_bff_secret_local_only',
    );
  });
  it('sends no secret when there is no address to vouch for', () => {
    vi.stubEnv('NEXORA_EDGE_BFF_SHARED_SECRET', 'configured-secret');
    expect(edgeHeadersFrom(new Headers({ 'user-agent': 'Browser/1.0' }), undefined)).toEqual({});
  });
  it('omits a missing user agent and truncates a long one to 500 characters', () => {
    vi.stubEnv('NEXORA_EDGE_BFF_SHARED_SECRET', 'configured-secret');
    const bare = edgeHeadersFrom(new Headers({ 'x-forwarded-for': '198.51.100.1' }), undefined);
    expect(bare).not.toHaveProperty('X-Nexora-Client-User-Agent');
    const long = edgeHeadersFrom(
      new Headers({ 'x-forwarded-for': '198.51.100.1', 'user-agent': 'x'.repeat(800) }),
      undefined,
    );
    expect(long['X-Nexora-Client-User-Agent']).toHaveLength(500);
  });
});
