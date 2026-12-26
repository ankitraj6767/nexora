import { afterEach, expect, it, vi } from 'vitest';
import {
  checkedCreatorAssertionOptions,
  getCreatorAssertion,
  creatorPasskeySupported,
} from './creator-webauthn';

const options = {
  challenge: 'A'.repeat(43),
  rpId: 'localhost',
  timeoutMs: 120_000,
  allowCredentials: [{ id: 'AQID', transports: ['internal'] }],
  userVerification: 'required',
};
afterEach(() => vi.unstubAllGlobals());
it.each([
  null,
  {},
  { ...options, challenge: 'short' },
  { ...options, rpId: 'https://localhost' },
  { ...options, rpId: '*.example.test' },
  { ...options, timeoutMs: 0 },
  { ...options, allowCredentials: [] },
  { ...options, allowCredentials: [{ id: 'a', transports: [] }] },
  { ...options, allowCredentials: [...options.allowCredentials, ...options.allowCredentials] },
  { ...options, userVerification: 'preferred' },
  { ...options, userVerification: 'discouraged' },
])('rejects missing/wrong/weaker factor options (%#)', (value) => {
  expect(checkedCreatorAssertionOptions(value)).toBeNull();
});
it('retains exact RP ID, challenge and known authenticator hints without exposing extra response fields', () => {
  const checked = checkedCreatorAssertionOptions({
    ...options,
    extra: 'unneeded',
    allowCredentials: [
      { ...options.allowCredentials[0], transports: ['internal', 'future-hint'], extra: 123 },
    ],
  });
  expect(checked).toEqual(options);
});
function fixture(host = 'localhost', secure = true) {
  const bytes = new Uint8Array([1, 2, 3]).buffer;
  const get = vi.fn().mockResolvedValue({
    id: 'AQID',
    type: 'public-key',
    rawId: bytes,
    authenticatorAttachment: 'platform',
    getClientExtensionResults: () => ({}),
    response: {
      clientDataJSON: bytes,
      authenticatorData: bytes,
      signature: bytes,
      userHandle: null,
    },
  });
  vi.stubGlobal('window', {
    PublicKeyCredential: class {},
    isSecureContext: secure,
    location: { hostname: host },
  });
  vi.stubGlobal('navigator', { credentials: { get } });
  return get;
}
it('uses browser-native assertion with the exact server RP and required user verification', async () => {
  const get = fixture();
  expect(creatorPasskeySupported()).toBe(true);
  const exact = checkedCreatorAssertionOptions(options);
  if (!exact) throw Error('Invalid synthetic fixture');
  const result = await getCreatorAssertion(exact);
  expect(get).toHaveBeenCalledOnce();
  const request: unknown = get.mock.calls[0]?.[0];
  expect(request).toMatchObject({
    publicKey: { rpId: 'localhost', userVerification: 'required', timeout: 120_000 },
  });
  expect(JSON.parse(result) as unknown).toEqual({
    id: 'AQID',
    type: 'public-key',
    rawId: 'AQID',
    authenticatorAttachment: 'platform',
    clientExtensionResults: {},
    response: {
      clientDataJSON: 'AQID',
      authenticatorData: 'AQID',
      signature: 'AQID',
      userHandle: null,
    },
  });
});
it.each([
  ['foreign.example.test', true],
  ['localhost', false],
])('never starts a ceremony on a wrong RP host or insecure context', async (host, secure) => {
  const get = fixture(host, secure);
  const exact = checkedCreatorAssertionOptions(options);
  if (!exact) throw Error('Invalid synthetic fixture');
  await expect(getCreatorAssertion(exact)).rejects.toMatchObject({ name: 'SecurityError' });
  expect(get).not.toHaveBeenCalled();
});
