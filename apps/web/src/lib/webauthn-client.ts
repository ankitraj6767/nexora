/**
 * Browser-side WebAuthn: turning the API's options into `navigator.credentials` calls and the results
 * back into the JSON shapes `webauthn4j` parses (`RegistrationResponseJSON`, `AuthenticationResponseJSON`).
 *
 * Assembled by hand rather than with `PublicKeyCredential.toJSON()` / `parseRequestOptionsFromJSON`,
 * which are newer than several browsers this app supports. The shapes match `e2e/passkey.spec.ts`,
 * which proves them against the real server with a virtual authenticator.
 *
 * Nothing here holds a credential: the options carry a server challenge, and the result is a signature
 * over it. The MFA ticket and the session never pass through this module.
 */

export interface RegistrationOptionsJSON {
  challenge: string;
  rpId: string;
  rpName: string;
  userHandle: string;
  userName: string;
  userDisplayName: string;
  algorithms: number[];
  timeoutMs: number;
  excludeCredentials: string[];
  userVerification: string;
  /** `authenticatorSelection.residentKey`; the server asks for `preferred`. Absent from older servers. */
  residentKey?: string;
}

export interface AssertionOptionsJSON {
  challenge: string;
  rpId: string;
  timeoutMs: number;
  allowCredentials: { id: string; transports: string[] }[];
  userVerification: string;
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toBase64Url(buffer: ArrayBuffer | null): string | null {
  if (!buffer) {
    return null;
  }
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Whether this browser can run a ceremony at all. */
export function webauthnSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.PublicKeyCredential === 'function' &&
    typeof navigator.credentials?.get === 'function'
  );
}

/**
 * A human sentence for a ceremony that did not complete.
 *
 * `NotAllowedError` is what every browser raises for "the user cancelled", "timed out" and "no matching
 * key" alike, deliberately — so the message covers all three rather than guessing.
 */
export function describeWebauthnError(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError') {
      return 'The passkey request was cancelled or timed out. Try again when you are ready.';
    }
    if (error.name === 'InvalidStateError') {
      return 'This device already has a passkey for your account.';
    }
    if (error.name === 'SecurityError') {
      return 'Passkeys are not available on this address. Use the site’s main address and try again.';
    }
  }
  return 'Your passkey could not be used. Try again, or use another sign-in method.';
}

/**
 * Whether this browser offers passkeys in the username field's autofill ("conditional UI").
 *
 * False wherever it cannot be confirmed — an older browser without the probe, or one that answers no — so the
 * page then relies on the explicit "Sign in with a passkey" button alone rather than on a request nobody sees.
 */
export async function conditionalMediationAvailable(): Promise<boolean> {
  if (!webauthnSupported()) {
    return false;
  }
  const probe = (
    window.PublicKeyCredential as unknown as {
      isConditionalMediationAvailable?: () => Promise<boolean>;
    }
  ).isConditionalMediationAvailable;
  if (typeof probe !== 'function') {
    return false;
  }
  try {
    return await probe.call(window.PublicKeyCredential);
  } catch {
    return false;
  }
}

/** How a request is surfaced: a modal sheet (the default), or quietly in the username field's autofill. */
export interface AssertionRequest {
  mediation?: 'conditional';
  /** Aborts a pending request — a conditional one waits indefinitely and must be cancelled before another. */
  signal?: AbortSignal;
}

/** Runs `navigator.credentials.get` and returns the serialised `AuthenticationResponseJSON`. */
export async function getAssertion(
  options: AssertionOptionsJSON,
  request: AssertionRequest = {},
): Promise<string> {
  const credential = (await navigator.credentials.get({
    ...(request.mediation
      ? { mediation: request.mediation as CredentialMediationRequirement }
      : {}),
    ...(request.signal ? { signal: request.signal } : {}),
    publicKey: {
      challenge: fromBase64Url(options.challenge),
      rpId: options.rpId,
      timeout: options.timeoutMs,
      allowCredentials: options.allowCredentials.map((allowed) => ({
        type: 'public-key' as const,
        id: fromBase64Url(allowed.id),
        transports: allowed.transports as AuthenticatorTransport[],
      })),
      userVerification: options.userVerification as UserVerificationRequirement,
    },
  })) as PublicKeyCredential | null;

  if (!credential) {
    throw new DOMException('No credential returned', 'NotAllowedError');
  }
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

/** Runs `navigator.credentials.create` and returns the serialised `RegistrationResponseJSON`. */
export async function createCredential(options: RegistrationOptionsJSON): Promise<string> {
  const credential = (await navigator.credentials.create({
    publicKey: {
      challenge: fromBase64Url(options.challenge),
      rp: { id: options.rpId, name: options.rpName },
      user: {
        id: fromBase64Url(options.userHandle),
        name: options.userName,
        displayName: options.userDisplayName,
      },
      pubKeyCredParams: options.algorithms.map((alg) => ({ type: 'public-key' as const, alg })),
      timeout: options.timeoutMs,
      excludeCredentials: options.excludeCredentials.map((id) => ({
        type: 'public-key' as const,
        id: fromBase64Url(id),
      })),
      authenticatorSelection: {
        userVerification: options.userVerification as UserVerificationRequirement,
        // A discoverable credential is what "Sign in with a passkey" needs. The server says so; `preferred`
        // when it does not, which was the value before it did.
        residentKey: (options.residentKey ?? 'preferred') as ResidentKeyRequirement,
      },
      attestation: 'none',
    },
  })) as PublicKeyCredential | null;

  if (!credential) {
    throw new DOMException('No credential returned', 'NotAllowedError');
  }
  const response = credential.response as AuthenticatorAttestationResponse;

  return JSON.stringify({
    id: credential.id,
    rawId: toBase64Url(credential.rawId),
    type: credential.type,
    authenticatorAttachment: credential.authenticatorAttachment,
    clientExtensionResults: credential.getClientExtensionResults(),
    response: {
      clientDataJSON: toBase64Url(response.clientDataJSON),
      attestationObject: toBase64Url(response.attestationObject),
      transports: typeof response.getTransports === 'function' ? response.getTransports() : [],
    },
  });
}
