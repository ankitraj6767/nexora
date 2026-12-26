/** Exact backend options for an assertion at the password-bound creator MFA step. */
export interface CreatorAssertionOptions {
  challenge: string;
  rpId: string;
  timeoutMs: number;
  allowCredentials: { id: string; transports: AuthenticatorTransport[] }[];
  userVerification: 'required';
}
const RP_ID = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
function transport(value: unknown): value is AuthenticatorTransport {
  return (
    value === 'usb' ||
    value === 'nfc' ||
    value === 'ble' ||
    value === 'internal' ||
    value === 'hybrid'
  );
}
export function checkedCreatorAssertionOptions(value: unknown): CreatorAssertionOptions | null {
  const body = object(value);
  if (
    !body ||
    typeof body.challenge !== 'string' ||
    !/^[A-Za-z0-9_-]{43}$/.test(body.challenge) ||
    typeof body.rpId !== 'string' ||
    body.rpId.length > 253 ||
    !RP_ID.test(body.rpId) ||
    typeof body.timeoutMs !== 'number' ||
    !Number.isInteger(body.timeoutMs) ||
    body.timeoutMs < 1 ||
    body.timeoutMs > 300_000 ||
    body.userVerification !== 'required' ||
    !Array.isArray(body.allowCredentials) ||
    !body.allowCredentials.length ||
    body.allowCredentials.length > 10
  )
    return null;
  const records: unknown[] = body.allowCredentials;
  const allowCredentials: CreatorAssertionOptions['allowCredentials'] = [];
  const ids = new Set<string>();
  for (const entry of records) {
    const item = object(entry);
    if (
      !item ||
      typeof item.id !== 'string' ||
      !/^[A-Za-z0-9_-]{2,1364}$/.test(item.id) ||
      item.id.length % 4 === 1 ||
      ids.has(item.id) ||
      !Array.isArray(item.transports)
    )
      return null;
    ids.add(item.id);
    const values: unknown[] = item.transports;
    // Transports are optional authenticator hints; the credential ID and required UV remain unchanged.
    allowCredentials.push({ id: item.id, transports: values.filter(transport) });
  }
  return {
    challenge: body.challenge,
    rpId: body.rpId,
    timeoutMs: body.timeoutMs,
    allowCredentials,
    userVerification: 'required',
  };
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const base = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base.padEnd(base.length + ((4 - (base.length % 4)) % 4), '='));
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
function toBase64Url(buffer: ArrayBuffer | null): string | null {
  if (!buffer) return null;
  let binary = '';
  for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function creatorPasskeySupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    typeof window.PublicKeyCredential === 'function' &&
    typeof navigator.credentials?.get === 'function'
  );
}
export function describeCreatorPasskeyError(error: unknown): string {
  if (error instanceof DOMException && error.name === 'NotAllowedError')
    return 'The passkey request was cancelled or timed out. Try again when you are ready.';
  if (error instanceof DOMException && error.name === 'SecurityError')
    return 'Passkeys are not available at this Studio address. Ask support to configure the exact origin.';
  return 'Your passkey could not be used. Try again when you are ready.';
}

/** Browser-native cryptography only, on the unchanged server RP ID and required user verification. */
export async function getCreatorAssertion(options: CreatorAssertionOptions): Promise<string> {
  if (!creatorPasskeySupported()) throw new DOMException('Passkeys unavailable', 'SecurityError');
  const exact = checkedCreatorAssertionOptions(options);
  if (!exact) throw new DOMException('Invalid assertion options', 'SecurityError');
  const host = window.location.hostname.toLowerCase();
  const rp = exact.rpId.toLowerCase();
  if (host !== rp && !host.endsWith(`.${rp}`))
    throw new DOMException('Wrong relying party', 'SecurityError');
  const challenge = fromBase64Url(exact.challenge);
  if (challenge.length !== 32) throw new DOMException('Incorrect challenge', 'SecurityError');
  const credential = (await navigator.credentials.get({
    publicKey: {
      challenge,
      rpId: exact.rpId,
      timeout: exact.timeoutMs,
      allowCredentials: exact.allowCredentials.map((item) => ({
        type: 'public-key',
        id: fromBase64Url(item.id),
        transports: item.transports,
      })),
      userVerification: 'required',
    },
  })) as PublicKeyCredential | null;
  if (!credential) throw new DOMException('No credential returned', 'NotAllowedError');
  const response = credential.response as AuthenticatorAssertionResponse;
  return JSON.stringify({
    id: credential.id,
    rawId: toBase64Url(credential.rawId),
    type: credential.type,
    authenticatorAttachment: credential.authenticatorAttachment,
    clientExtensionResults: credential.getClientExtensionResults(),
    response: {
      clientDataJSON: toBase64Url(response.clientDataJSON),
      authenticatorData: toBase64Url(response.authenticatorData),
      signature: toBase64Url(response.signature),
      userHandle: toBase64Url(response.userHandle),
    },
  });
}
