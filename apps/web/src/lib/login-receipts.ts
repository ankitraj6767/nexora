import type { TokenResponse } from './types';

function row(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
function credential(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !/\s/.test(value);
}
function instant(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}
/** Exact shared native flat TokenResponse; tokens remain server-side and are never logged. */
export function completeSessionReceipt(value: unknown): value is TokenResponse {
  const receipt = row(value);
  return (
    !!receipt &&
    receipt.tokenType === 'Bearer' &&
    credential(receipt.accessToken) &&
    credential(receipt.refreshToken) &&
    typeof receipt.expiresIn === 'number' &&
    Number.isSafeInteger(receipt.expiresIn) &&
    receipt.expiresIn > 0 &&
    instant(receipt.accessTokenExpiresAt) &&
    instant(receipt.refreshTokenExpiresAt) &&
    typeof receipt.sessionId === 'string' &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(receipt.sessionId)
  );
}
export function completeLoginJson(headers: Headers): boolean {
  const media = headers.get('content-type');
  return (
    !headers.has('content-range') &&
    media !== null &&
    !media.includes(',') &&
    media.split(';', 1)[0]?.trim().toLowerCase() === 'application/json'
  );
}
const factorNames = new Set(['totp', 'recovery-code', 'webauthn']);
function methods(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= factorNames.size &&
    value.every((entry: unknown) => typeof entry === 'string' && factorNames.has(entry)) &&
    new Set(value).size === value.length &&
    (value.includes('totp') || value.includes('webauthn'))
  );
}
export type ConfirmedLoginReceipt =
  | { status: 'AUTHENTICATED'; tokens: TokenResponse; newDevice: boolean; reactivated: boolean }
  | { status: 'MFA_REQUIRED'; mfa: { ticket: string; methods: string[]; expiresAt: string } }
  | {
      status: 'DEVICE_VERIFICATION_REQUIRED';
      device: {
        ticket: string;
        channel: 'EMAIL' | 'SMS';
        destinationHint: string;
        expiresAt: string;
      };
    };
/** Exactly one native outcome can be populated; never infer authentication from a ticket or vice versa. */
export function confirmedLoginReceipt(
  value: unknown,
  now = Date.now(),
): ConfirmedLoginReceipt | null {
  const receipt = row(value);
  if (
    !receipt ||
    typeof receipt.newDevice !== 'boolean' ||
    typeof receipt.reactivated !== 'boolean' ||
    receipt.signup != null
  )
    return null;
  if (
    receipt.status === 'AUTHENTICATED' &&
    receipt.mfa == null &&
    receipt.deviceVerification == null &&
    completeSessionReceipt(receipt.tokens)
  ) {
    return {
      status: receipt.status,
      tokens: receipt.tokens,
      newDevice: receipt.newDevice,
      reactivated: receipt.reactivated,
    };
  }
  if (
    receipt.status === 'MFA_REQUIRED' &&
    receipt.newDevice === false &&
    receipt.reactivated === false &&
    receipt.tokens == null &&
    receipt.deviceVerification == null
  ) {
    const mfa = row(receipt.mfa);
    if (
      mfa &&
      credential(mfa.mfaTicket) &&
      methods(mfa.methods) &&
      instant(mfa.expiresAt) &&
      Date.parse(mfa.expiresAt) > now
    ) {
      return {
        status: receipt.status,
        mfa: { ticket: mfa.mfaTicket, methods: [...mfa.methods], expiresAt: mfa.expiresAt },
      };
    }
  }
  if (
    receipt.status === 'DEVICE_VERIFICATION_REQUIRED' &&
    receipt.newDevice === true &&
    receipt.reactivated === false &&
    receipt.tokens == null &&
    receipt.mfa == null
  ) {
    const device = row(receipt.deviceVerification);
    if (
      device &&
      credential(device.deviceTicket) &&
      (device.channel === 'EMAIL' || device.channel === 'SMS') &&
      typeof device.destinationHint === 'string' &&
      !!device.destinationHint.trim() &&
      instant(device.expiresAt) &&
      Date.parse(device.expiresAt) > now
    ) {
      return {
        status: receipt.status,
        device: {
          ticket: device.deviceTicket,
          channel: device.channel,
          destinationHint: device.destinationHint,
          expiresAt: device.expiresAt,
        },
      };
    }
  }
  return null;
}
